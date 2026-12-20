use super::*;

#[tokio::test]
async fn browser_catalog_takes_over_expired_lease_without_change_event() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    let cookie = connect(&app, "browser-owner", 1).await;
    let client = mongodb::Client::with_uri_str(&app.uri).await.unwrap();
    let grants = client
        .database(&app.database)
        .collection::<mongodb::bson::Document>("oauthGrants");
    let until = mongodb::bson::DateTime::from_millis((unix_now() + 2) * 1000);
    let result = grants
        .update_one(
            doc! {"active":true},
            doc! {"$set":{"lease":"abandoned","leaseUntil":until}},
        )
        .await
        .unwrap();
    assert_eq!(result.matched_count, 1);
    let reply = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        browser(&app, &cookie, "spaces", Some(json!({}))),
    )
    .await
    .unwrap();
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(app.nyx.oauth.0.lock().unwrap().refreshes, 1);
}

#[tokio::test]
async fn browser_catalog_recovers_after_provider_failures_without_reconnecting() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    create_org(&app).await;
    let cookie = connect(&app, "browser-owner", 1).await;
    for stage in ["refresh", "userinfo", "organizations"] {
        {
            let mut provider = app.nyx.oauth.0.lock().unwrap();
            provider.refresh_down = stage == "refresh";
            provider.userinfo_down = stage == "userinfo";
            provider.orgs_down = stage == "organizations";
        }
        let failed = browser(&app, &cookie, "spaces", Some(json!({}))).await;
        assert_eq!(failed.status, StatusCode::SERVICE_UNAVAILABLE, "{stage}");
        assert_eq!(failed.body["code"], "nyxid_oauth_unavailable");
        assert!(failed.body.get("items").is_none());
        assert_eq!(session(&app, &cookie).await.body["connected"], true);
    }
    app.nyx.oauth.0.lock().unwrap().orgs_down = false;
    let recovered = browser(&app, &cookie, "spaces", Some(json!({}))).await;
    assert_eq!(recovered.status, StatusCode::OK);
    assert_eq!(recovered.body["items"][0]["id"], "oauth-hall");
    // 第一次上游拒绝服务，第二次轮换成功，后续使用已持久化的令牌。
    assert_eq!(app.nyx.oauth.0.lock().unwrap().refreshes, 2);
}

#[tokio::test]
async fn browser_catalog_waits_for_slow_viewer_refresh() {
    use std::time::{Duration, Instant};

    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    create_org(&app).await;
    let cookie = connect(&app, "browser-owner", 1).await;
    let entered = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    {
        let mut provider = app.nyx.oauth.0.lock().unwrap();
        provider.refresh_entered = Some(entered.clone());
        provider.refresh_gate = Some(release.clone());
    }
    let viewer = browser(&app, &cookie, "view/spaces/oauth-hall", None);
    let catalogs = async {
        tokio::time::timeout(Duration::from_secs(5), entered.notified())
            .await
            .unwrap();
        // 超过旧的 30 × 100 ms 租约等待上限，仍在上游 12 秒超时以内。
        let start = Instant::now();
        let list = futures_util::future::join_all((0..12).map(|_| async {
            let reply = browser(&app, &cookie, "spaces", Some(json!({}))).await;
            (reply, start.elapsed())
        }));
        let (results, ()) = tokio::join!(list, async {
            tokio::time::sleep(Duration::from_secs(4)).await;
            release.notify_one();
        });
        results
    };
    let (viewer, results) = tokio::join!(viewer, catalogs);
    let refreshes = app.nyx.oauth.0.lock().unwrap().refreshes;
    eprintln!(
        "查看器 {}，刷新 {refreshes} 次，目录状态及延迟 {:?}",
        viewer.status,
        results
            .iter()
            .map(|(r, t)| (r.status, t.as_millis()))
            .collect::<Vec<_>>()
    );
    assert_eq!(viewer.status, StatusCode::OK);
    assert_eq!(refreshes, 1);
    for (reply, _) in results {
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.body["items"][0]["id"], "oauth-hall");
    }
}

async fn browser(app: &TestApp, cookie: &str, path: &str, body: Option<Value>) -> Reply {
    let s = session(app, cookie).await;
    app.send(
        Method::POST,
        &format!("{ROOT}/{path}"),
        &[
            ("cookie", cookie),
            ("origin", ORIGIN),
            ("x-csrf-token", s.body["csrfToken"].as_str().unwrap()),
        ],
        body,
    )
    .await
}
#[tokio::test]
async fn browser_catalog_is_scoped_paginated_and_never_discloses_other_owners_or_secrets() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    create_org(&app).await;
    for (space, owner) in [("a-mine", "browser-owner"), ("z-other", "another-owner")] {
        assert_eq!(
            app.create(&identity(owner), None, space_body(space, "person", owner))
                .await
                .status,
            StatusCode::CREATED
        );
    }
    let cookie = connect(&app, "browser-owner", 3600).await;
    let listed = browser(&app, &cookie, "spaces", Some(json!({}))).await;
    assert_eq!(listed.status, StatusCode::OK, "{}", listed.body);
    assert_eq!(listed.headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        listed.body["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["a-mine", "oauth-hall"]
    );
    assert_eq!(listed.body["items"][0]["access"], "manage");
    for secret in [
        "shareTokens",
        "ownerEvidence",
        "contact_email",
        "oauth-access",
    ] {
        assert!(!listed.body.to_string().contains(secret));
    }
    let page = browser(&app, &cookie, "spaces", Some(json!({"after":"a-mine"}))).await;
    assert_eq!(page.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        browser(
            &app,
            &cookie,
            "spaces",
            Some(json!({"subject":"another-owner"}))
        )
        .await
        .status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let bad = app
        .send(
            Method::POST,
            &format!("{ROOT}/spaces"),
            &[("cookie", &cookie)],
            Some(json!({})),
        )
        .await;
    assert_eq!(bad.status, StatusCode::FORBIDDEN);
    app.nyx.oauth.0.lock().unwrap().role = Some("member".into());
    let member = browser(&app, &cookie, "spaces", Some(json!({}))).await;
    assert_eq!(member.body["items"][1]["access"], "read");
    app.nyx.oauth.0.lock().unwrap().role = None;
    let removed = browser(&app, &cookie, "spaces", Some(json!({}))).await;
    assert_eq!(removed.body["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        browser(&app, &cookie, "view/spaces/oauth-hall", None)
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    disconnect(&app, &cookie).await;
    assert_eq!(
        app.send(
            Method::POST,
            &format!("{ROOT}/spaces"),
            &[("cookie", &cookie), ("origin", ORIGIN)],
            Some(json!({}))
        )
        .await
        .status,
        StatusCode::FORBIDDEN
    );
}
#[tokio::test]
async fn browser_viewer_reads_unlisted_space_without_issuing_shares_or_authenticating_mutations() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    create_org(&app).await;
    let cookie = connect(&app, "browser-owner", 3600).await;
    let initial = app.read("oauth-hall", &identity(ORG), None).await;
    assert_eq!(
        app.public("oauth-hall", None).await.status,
        StatusCode::NOT_FOUND
    );
    let base = "view/spaces/oauth-hall";
    for path in [
        base.to_owned(),
        format!("{base}/head"),
        format!("{base}/timeline"),
        format!("{base}/snapshot?seq=0"),
        format!("{base}/snapshot?at=2026-01-01T00:00:00Z"),
        format!("{base}/state?at=2026-01-01T00:00:00Z"),
        format!("{base}/events?from=2026-01-01T00:00:00Z&to=2026-01-01T01:00:00Z"),
        format!(
            "{base}/events/density?from=2026-01-01T00:00:00Z&to=2026-01-01T01:00:00Z&bucket=60"
        ),
    ] {
        let r = browser(&app, &cookie, &path, None).await;
        assert_eq!(r.status, StatusCode::OK, "{path}: {}", r.body);
        assert_eq!(r.headers[header::CACHE_CONTROL], "no-store");
        assert!(!r.body.to_string().contains("shareTokens"));
    }
    let wrong = browser(&app, &cookie, &format!("{base}?universe=other"), None).await;
    assert_eq!(wrong.status, StatusCode::NOT_FOUND);
    let unsigned = app
        .send(
            Method::GET,
            "/api/v1/spaces/oauth-hall",
            &[("cookie", &cookie)],
            None,
        )
        .await;
    assert_eq!(unsigned.status, StatusCode::UNAUTHORIZED);
    let mutation = app
        .send(
            Method::POST,
            "/api/v1/admin/spaces",
            &[("cookie", &cookie)],
            Some(space_body("bad-space", "person", "browser-owner")),
        )
        .await;
    assert_eq!(mutation.status, StatusCode::UNAUTHORIZED);
    let after = app.read("oauth-hall", &identity(ORG), None).await;
    assert_eq!(initial.body, after.body);
}

#[tokio::test]
async fn browser_share_requires_management_and_reuses_a_read_only_link_until_rotation() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    let created = create_org(&app).await;
    let original = format!(
        "Share {}",
        created.body["shareToken"]["token"].as_str().unwrap()
    );
    let cookie = connect(&app, "browser-owner", 3600).await;
    let path = "spaces/oauth-hall/share";

    let unchecked = app
        .send(
            Method::POST,
            &format!("{ROOT}/{path}"),
            &[("cookie", &cookie)],
            None,
        )
        .await;
    assert_eq!(unchecked.status, StatusCode::FORBIDDEN);
    app.nyx.oauth.0.lock().unwrap().role = Some("viewer".into());
    assert_eq!(
        browser(&app, &cookie, path, None).await.status,
        StatusCode::FORBIDDEN
    );

    app.nyx.oauth.0.lock().unwrap().role = Some("admin".into());
    let (first, duplicate) = tokio::join!(
        browser(&app, &cookie, path, None),
        browser(&app, &cookie, path, None)
    );
    assert_eq!(first.status, StatusCode::OK, "{}", first.body);
    assert_eq!(first.headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(duplicate.status, StatusCode::OK);
    assert_eq!(first.body, duplicate.body);
    let share = format!("Share {}", first.body["token"].as_str().unwrap());
    assert_ne!(share, original);
    assert_eq!(
        app.public("oauth-hall", None).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        app.public("oauth-hall", Some(&share)).await.status,
        StatusCode::OK
    );
    assert_eq!(
        app.public("oauth-hall", Some(&original)).await.status,
        StatusCode::OK
    );
    let mutation = app
        .send(
            Method::POST,
            "/api/v1/admin/spaces/oauth-hall/share-tokens",
            &[("authorization", &share)],
            None,
        )
        .await;
    assert_eq!(mutation.status, StatusCode::UNAUTHORIZED);

    let rotated = app
        .send(
            Method::POST,
            "/api/v1/admin/spaces/oauth-hall/share-tokens",
            &[("x-nyxid-identity-token", &identity(ORG))],
            None,
        )
        .await;
    assert_eq!(rotated.status, StatusCode::CREATED);
    assert_eq!(
        app.public("oauth-hall", Some(&share)).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        app.public("oauth-hall", Some(&original)).await.status,
        StatusCode::NOT_FOUND
    );
    let renewed = browser(&app, &cookie, path, None).await;
    assert_eq!(renewed.status, StatusCode::OK);
    assert_ne!(first.body, renewed.body);
    let renewed = format!("Share {}", renewed.body["token"].as_str().unwrap());
    assert_eq!(
        app.public("oauth-hall", Some(&renewed)).await.status,
        StatusCode::OK
    );

    let mut public_space = space_body("open-hall", "person", "browser-owner");
    public_space["visibility"] = json!("public");
    assert_eq!(
        app.create(&identity("browser-owner"), None, public_space)
            .await
            .status,
        StatusCode::CREATED
    );
    let public_link = browser(&app, &cookie, "spaces/open-hall/share", None).await;
    assert_eq!(public_link.status, StatusCode::OK);
    assert_eq!(public_link.body, json!({"token": null}));
    assert_eq!(app.public("open-hall", None).await.status, StatusCode::OK);
}

#[tokio::test]
async fn browser_viewer_reuses_successful_checks_and_rechecks_after_expiry_or_reconnect() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    create_org(&app).await;
    let cookie = connect(&app, "browser-owner", 3600).await;
    let userinfo_calls = app.nyx.oauth.0.lock().unwrap().userinfo_calls;
    let role_calls = app.nyx.seen_credentials.lock().unwrap().len();
    let base = "view/spaces/oauth-hall";
    assert_eq!(
        browser(&app, &cookie, base, None).await.status,
        StatusCode::OK
    );
    assert_eq!(
        browser(&app, &cookie, &format!("{base}/head"), None)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        app.nyx.oauth.0.lock().unwrap().userinfo_calls,
        userinfo_calls + 1
    );
    assert_eq!(
        app.nyx.seen_credentials.lock().unwrap().len(),
        role_calls + 1
    );

    app.nyx.oauth.0.lock().unwrap().role_failure = Some(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        browser(&app, &cookie, base, None).await.status,
        StatusCode::OK
    );
    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    let unavailable = browser(&app, &cookie, base, None).await;
    assert_eq!(unavailable.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(unavailable.body["code"], "org_membership_unavailable");
    assert_eq!(
        app.nyx.oauth.0.lock().unwrap().userinfo_calls,
        userinfo_calls + 2
    );
    assert_eq!(
        app.nyx.seen_credentials.lock().unwrap().len(),
        role_calls + 2
    );
    app.nyx.oauth.0.lock().unwrap().role_failure = None;
    assert_eq!(
        browser(&app, &cookie, base, None).await.status,
        StatusCode::OK
    );

    app.nyx.oauth.0.lock().unwrap().userinfo_down = true;
    let live_check = check_connection(&app, &cookie, json!({})).await;
    assert_eq!(live_check.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        browser(&app, &cookie, base, None).await.status,
        StatusCode::SERVICE_UNAVAILABLE
    );
    app.nyx.oauth.0.lock().unwrap().userinfo_down = false;
    assert_eq!(
        browser(&app, &cookie, base, None).await.status,
        StatusCode::OK
    );

    app.nyx.oauth.0.lock().unwrap().role = None;
    let reconnected = connect(&app, "browser-owner", 3600).await;
    assert_eq!(
        browser(&app, &reconnected, base, None).await.status,
        StatusCode::NOT_FOUND
    );
    assert!(!session(&app, &cookie).await.body["connected"]
        .as_bool()
        .unwrap());
    app.nyx.oauth.0.lock().unwrap().role = Some("viewer".into());
    assert_eq!(
        browser(&app, &reconnected, base, None).await.status,
        StatusCode::OK
    );
    assert_eq!(
        disconnect(&app, &reconnected).await.status,
        StatusCode::NO_CONTENT
    );
    assert!(!session(&app, &reconnected).await.body["connected"]
        .as_bool()
        .unwrap());
}
#[tokio::test]
async fn browser_viewer_cannot_outlive_disconnect_during_membership_lookup() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    create_org(&app).await;
    let cookie = connect(&app, "browser-owner", 3600).await;
    let gate = Arc::new(tokio::sync::Notify::new());
    let entered = Arc::new(tokio::sync::Notify::new());
    {
        let mut s = app.nyx.oauth.0.lock().unwrap();
        s.role_gate = Some(gate.clone());
        s.role_entered = Some(entered.clone());
    }
    let read = browser(&app, &cookie, "view/spaces/oauth-hall", None);
    let disconnecting = async {
        entered.notified().await;
        assert_eq!(
            disconnect(&app, &cookie).await.status,
            StatusCode::NO_CONTENT
        );
        gate.notify_one();
    };
    let (reply, _) = tokio::join!(read, disconnecting);
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{}", reply.body);
}

#[tokio::test]
async fn browser_catalog_bounds_pages_and_skips_tombstones_and_inconsistent_org_evidence() {
    let Some(app) = TestApp::start_with_options(true, true).await else {
        return;
    };
    create_org(&app).await;
    let cookie = connect(&app, "browser-owner", 3600).await;
    let client = mongodb::Client::with_uri_str(&app.uri).await.unwrap();
    let spaces = client
        .database(&app.database)
        .collection::<mongodb::bson::Document>("spaces");
    let template = spaces
        .find_one(doc! {"_id":"oauth-hall"})
        .await
        .unwrap()
        .unwrap();
    for n in 0..42 {
        let mut row = template.clone();
        row.insert("_id", format!("page-{n:02}"));
        spaces.insert_one(row).await.unwrap();
    }
    let mut invalid = template.clone();
    invalid.insert("_id", "invalid-evidence");
    invalid.remove("ownerEvidence");
    spaces.insert_one(invalid).await.unwrap();
    let mut deleted = template;
    deleted.insert("_id", "deleted-space");
    deleted.insert("deletingAt", "2026-01-01T00:00:00Z");
    spaces.insert_one(deleted).await.unwrap();
    let page = browser(&app, &cookie, "spaces", Some(json!({}))).await;
    assert_eq!(page.status, StatusCode::OK, "{}", page.body);
    assert_eq!(page.body["items"].as_array().unwrap().len(), 40);
    assert_eq!(page.body["items"][0]["id"], "oauth-hall");
    assert_eq!(page.body["next"], "page-38");
    let next = browser(
        &app,
        &cookie,
        "spaces",
        Some(json!({"after":page.body["next"]})),
    )
    .await;
    assert_eq!(next.body["items"].as_array().unwrap().len(), 3);
    assert!(next.body["next"].is_null());
}

#[tokio::test]
async fn 浏览器沿根空间授权读取外部嵌套子空间并在退出后停止读取当前内容() {
    let app = TestApp::start_with_options(true, true)
        .await
        .expect("需要真实数据库");
    create_org(&app).await;
    for id in ["foreign-child", "foreign-leaf", "unrelated-space"] {
        assert_eq!(
            app.create(
                &identity("another-owner"),
                None,
                space_body(id, "person", "another-owner")
            )
            .await
            .status,
            StatusCode::CREATED
        );
    }
    let changed = app
        .send(
            Method::PATCH,
            "/api/v1/spaces/oauth-hall/composition",
            &[("x-nyxid-identity-token", &identity(ORG))],
            Some(json!({"invitations":["foreign-child"]})),
        )
        .await;
    assert_eq!(changed.status, StatusCode::OK, "{}", changed.body);
    for (parent, child) in [
        ("foreign-child", "foreign-leaf"),
        ("oauth-hall", "foreign-child"),
    ] {
        let added = app
            .send(
                Method::POST,
                &format!("/api/v1/spaces/{parent}/children/{child}"),
                &[("x-nyxid-identity-token", &identity("another-owner"))],
                Some(json!({"offset":[0,0,0],"rotation":0})),
            )
            .await;
        assert_eq!(added.status, StatusCode::OK, "{}", added.body);
    }
    let cookie = connect(&app, "browser-owner", 3600).await;
    assert_eq!(
        browser(&app, &cookie, "view/spaces/foreign-leaf", None)
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    let scene = browser(&app, &cookie, "view/spaces/oauth-hall/scene", None).await;
    assert_eq!(scene.status, StatusCode::OK, "{}", scene.body);
    assert_eq!(scene.body["members"].as_array().unwrap().len(), 3);
    for path in [
        "view/spaces/oauth-hall?universe=oauth-hall",
        "view/spaces/foreign-leaf?universe=oauth-hall/foreign-child",
        "view/spaces/foreign-leaf/head?universe=oauth-hall/foreign-child",
    ] {
        let reply = browser(&app, &cookie, path, None).await;
        assert_eq!(reply.status, StatusCode::OK, "{path}: {}", reply.body);
        assert_eq!(reply.headers[header::CACHE_CONTROL], "no-store");
    }
    for path in [
        "view/spaces/foreign-leaf?universe=oauth-hall",
        "view/spaces/foreign-leaf?universe=oauth-hall/foreign-child/oauth-hall",
        "view/spaces/unrelated-space?universe=oauth-hall/foreign-child",
    ] {
        assert_eq!(
            browser(&app, &cookie, path, None).await.status,
            StatusCode::NOT_FOUND,
            "{path}"
        );
    }
    let removed = app
        .send(
            Method::DELETE,
            "/api/v1/spaces/oauth-hall/children/foreign-child",
            &[("x-nyxid-identity-token", &identity(ORG))],
            None,
        )
        .await;
    assert_eq!(removed.status, StatusCode::OK, "{}", removed.body);
    assert_eq!(
        browser(
            &app,
            &cookie,
            "view/spaces/foreign-leaf/head?universe=oauth-hall/foreign-child",
            None
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        browser(&app, &cookie, "view/spaces/oauth-hall/scene", None)
            .await
            .body["members"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
