//! 工作室只读取公开空间和已发布资源。请求不能携带用户凭据或跟随重定向。
use reqwest::{redirect::Policy, Client, Url};
use sha2::{Digest, Sha256};
use std::{sync::LazyLock, time::Duration};
use tokio::sync::Semaphore;

const STAGING: &str = "https://chrono-metaverse-chronoai.apps.nyxid.ai/api/public/";
const CDN: &str = "https://cdn.unidrop.io/chronoai/chrono-metaverse/scene/";
const MIB: usize = 1024 * 1024;
static SLOTS: Semaphore = Semaphore::const_new(6);
static CLIENT: LazyLock<Result<Client, reqwest::Error>> = LazyLock::new(|| {
    Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .build()
});

fn space_id(id: &str) -> bool {
    (3..=64).contains(&id.len())
        && !id.starts_with('-')
        && !id.ends_with('-')
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

enum Resource<'a> {
    Index,
    Metadata,
    Chunk,
    Asset(&'a str),
}

fn resource(url: &str) -> Option<Resource<'_>> {
    if url.len() > 2048 || url.bytes().any(|b| b <= b' ' || b == b'#') {
        return None;
    }
    if let Some(path) = url.strip_prefix(CDN) {
        if path == "index.json" {
            return Some(Resource::Index);
        }
        let (key, ext) = path.strip_prefix("asset.")?.split_once('.')?;
        return (hash(key) && matches!(ext, "glb" | "png" | "jpg" | "jpeg" | "webp"))
            .then_some(Resource::Asset(key));
    }
    let path = url.strip_prefix(STAGING)?.split('?').next()?;
    let mut seq = false;
    let mut universe = false;
    for (k, v) in Url::parse(url).ok()?.query_pairs() {
        match k.as_ref() {
            "seq" if !seq && v.parse::<u64>().is_ok() => seq = true,
            "universe" if !universe && v.split('/').all(space_id) => universe = true,
            _ => return None,
        }
    }
    match path.split('/').collect::<Vec<_>>().as_slice() {
        ["spaces", id] | ["spaces", id, "head" | "scene"] if space_id(id) && !seq => {
            Some(Resource::Metadata)
        }
        ["spaces", id, "snapshot"] if space_id(id) && seq => Some(Resource::Metadata),
        [kind, file] if !seq => {
            let key = file.strip_suffix(".bin")?;
            match *kind {
                "assets" if hash(key) => Some(Resource::Asset(key)),
                "chunks" if hash(key) => Some(Resource::Chunk),
                _ => None,
            }
        }
        _ => None,
    }
}

// 二进制帧保留 HTTP 状态和 MIME，模型不经过 JSON 整数数组或 Base64。
async fn download(url: &str) -> Result<Vec<u8>, String> {
    let target = resource(url).ok_or("此地址不在工作室的公开资源范围内。")?;
    let (limit, seconds) = match target {
        Resource::Index => (2 * MIB, 5),
        Resource::Metadata => (64 * MIB, 30),
        Resource::Chunk => (4 * MIB, 30),
        Resource::Asset(_) => (128 * MIB, 30),
    };
    let _slot = SLOTS.acquire().await.map_err(|_| "下载已停止。")?;
    let mut response = CLIENT
        .as_ref()
        .map_err(|_| "无法初始化网络。")?
        .get(url)
        .timeout(Duration::from_secs(seconds))
        .send()
        .await
        .map_err(|_| "无法下载在线资源，请检查网络。")?;
    let status = response.status();
    let limit = if status.is_success() {
        limit
    } else {
        64 * 1024
    };
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err("在线资源超过单文件大小限制。".into());
    }
    let mime = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .filter(|v| v.len() <= u8::MAX as usize)
        .unwrap_or("application/octet-stream");
    let mut data = Vec::new();
    data.extend(status.as_u16().to_be_bytes());
    data.push(mime.len() as u8);
    data.extend_from_slice(mime.as_bytes());
    let start = data.len();
    while let Some(bytes) = response.chunk().await.map_err(|_| "下载中断，请重试。")? {
        if data.len() - start + bytes.len() > limit {
            return Err("在线资源超过单文件大小限制。".into());
        }
        data.extend_from_slice(&bytes);
    }
    // 源站兜底资源也必须符合其公开哈希。
    if let Resource::Asset(key) = target {
        if status.is_success() && format!("{:x}", Sha256::digest(&data[start..])) != key {
            return Err("在线资源完整性校验失败。".into());
        }
    }
    Ok(data)
}

#[tauri::command]
pub async fn staging_get(url: String) -> Result<tauri::ipc::Response, String> {
    download(&url).await.map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "需联网读取 staging 的公开前厅快照"]
    fn public_snapshot() {
        async fn metadata(suffix: &str) -> serde_json::Value {
            let frame = download(&format!("{STAGING}spaces/chronoai-lobby{suffix}"))
                .await
                .unwrap();
            assert_eq!(u16::from_be_bytes([frame[0], frame[1]]), 200);
            serde_json::from_slice(&frame[3 + frame[2] as usize..]).unwrap()
        }
        tauri::async_runtime::block_on(async {
            let info = metadata("").await;
            let scene = metadata("/scene").await;
            let seq = info["head"]["seq"].as_u64().unwrap();
            let snapshot = metadata(&format!("/snapshot?seq={seq}")).await;
            assert_eq!(info["id"], "chronoai-lobby");
            assert_eq!(snapshot["spaceId"], info["id"]);
            assert_eq!(snapshot["seq"], seq);
            assert!(scene["members"].is_array());
            println!("已匿名获取前厅第 {seq} 版快照与空间组成。");
        });
    }

    #[test]
    #[ignore = "需联网读取 staging 与 CDN 的已发布前厅模型"]
    fn public_delivery() {
        tauri::async_runtime::block_on(async {
            let h = "0766eedb8c4dc8ffde6db774eb0881d3b49f6df754517b4a3dce8e55486a09cc";
            let body = |frame: Vec<u8>| {
                assert_eq!(&frame[..2], &200_u16.to_be_bytes());
                frame[3 + frame[2] as usize..].to_vec()
            };
            let index = body(download(&format!("{CDN}index.json")).await.unwrap());
            let data: serde_json::Value = serde_json::from_slice(&index).unwrap();
            let key = format!("{:x}", Sha256::digest(format!("cdn:{h}")));
            assert_eq!(data["files"][key], "glb");
            let cdn = body(download(&format!("{CDN}asset.{h}.glb")).await.unwrap());
            let origin = body(download(&format!("{STAGING}assets/{h}.bin")).await.unwrap());
            assert_eq!(&cdn[..4], b"glTF");
            assert!(cdn == origin);
            println!("CDN 与源站返回相同模型，共 {} 字节", cdn.len());
        });
    }

    #[test]
    fn only_allows_published_staging_resources() {
        let h = "f".repeat(64);
        for path in [
            "spaces/my-room",
            "spaces/my-room/head",
            "spaces/my-room/scene",
            "spaces/my-room/snapshot?seq=3&universe=first%2Fsecond",
            &format!("assets/{h}.bin"),
            &format!("chunks/{h}.bin?universe=first"),
        ] {
            assert!(resource(&format!("{STAGING}{path}")).is_some(), "{path}");
        }
        for path in [
            "previews/assets/abcd",
            "spaces/abc?token=abc",
            "spaces/abc?universe=a%2F..",
            "../v1/admin/spaces",
            "spaces/abc%2Fdef",
            "spaces/abc/snapshot?seq=4&seq=2",
            "spaces/abc/external",
            "spaces/abc#test",
        ] {
            assert!(resource(&format!("{STAGING}{path}")).is_none(), "{path}");
        }
        assert!(resource(&format!("{CDN}asset.{h}.glb")).is_some());
        for url in [
            format!("{CDN}index.json?share=x"),
            format!("{CDN}asset.{h}.py"),
            format!("{CDN}asset.{h}.jpg/../x"),
            format!("{CDN}asset.abc.png"),
            format!("{}index.json", CDN.replace("cdn.", "test@cdn.")),
            format!("{}spaces/abc", STAGING.replace("https:", "http:")),
            format!(
                "{}spaces/abc",
                STAGING.replace("nyxid.ai", "nyxid.ai.example")
            ),
        ] {
            assert!(resource(&url).is_none(), "{url}");
        }
    }
}
