mod engine;
mod network;
mod projects;
mod render;

use projects::transfer::Transfers;
use projects::{Output, Project};
use std::{path::PathBuf, process::Command, sync::Mutex};
use tauri::{ipc::Response, AppHandle, Emitter, Manager};

static JOB: Mutex<()> = Mutex::new(());

async fn local<T: Send + 'static>(
    app: AppHandle,
    task: impl FnOnce(PathBuf, AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(feature = "smoke")]
        let root = app.state::<tempfile::TempDir>().path().to_owned();
        #[cfg(not(feature = "smoke"))]
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| "找不到应用数据目录。")?;
        task(root, app)
    })
    .await
    .map_err(|_| "本地任务异常中止，请重试。".to_owned())?
}

fn progress(app: AppHandle) -> impl Fn(String) {
    move |message| {
        let _ = app.emit_to("main", "progress", message);
    }
}

#[tauri::command]
async fn projects(app: AppHandle) -> Result<Vec<Project>, String> {
    local(app, |root, _| projects::list(&root)).await
}

#[tauri::command]
async fn import_model(app: AppHandle) -> Result<Option<Project>, String> {
    let Some(selected) = rfd::AsyncFileDialog::new()
        .add_filter("GLB 三维模型", &["glb"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    local(app, move |root, _| {
        projects::import(&root, selected.path()).map(Some)
    })
    .await
}

#[tauri::command]
async fn save_online(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Project, String> {
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|s| s.to_str().ok())
            .ok_or("缺少在线空间信息。")
    };
    let id = header("x-space-id")?.to_owned();
    let name = percent_encoding::percent_decode_str(header("x-space-name")?)
        .decode_utf8()
        .map_err(|_| "空间名称格式不正确。")?
        .into_owned();
    let seq = header("x-space-seq")?
        .parse()
        .map_err(|_| "空间版本无效。")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("未收到模型。".into());
    };
    if bytes.len() > projects::BLOCK {
        return Err("大模型需要分块写入。".into());
    }
    let bytes = bytes.clone();
    local(app, move |root, _| {
        projects::save_online(&root, &id, &name, seq, &bytes)
    })
    .await
}

#[tauri::command]
async fn online_start(
    app: AppHandle,
    id: String,
    name: String,
    seq: u64,
    bytes: u64,
) -> Result<String, String> {
    local(app, move |root, app| {
        app.state::<Transfers>()
            .start_upload(&root, &id, &name, seq, bytes)
    })
    .await
}

#[tauri::command]
async fn online_part(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .ok_or("无效的分块信息。")
    };
    let token = header("x-transfer")?;
    let offset = header("x-offset")?
        .parse()
        .map_err(|_| "无效的分块位置。")?;
    let tauri::ipc::InvokeBody::Raw(block) = request.body() else {
        return Err("缺少分块内容。".into());
    };
    app.state::<Transfers>().append(token, offset, block)
}

#[tauri::command]
async fn online_finish(app: AppHandle, token: String) -> Result<Project, String> {
    local(app, move |root, app| {
        app.state::<Transfers>().finish(&root, &token)
    })
    .await
}

#[tauri::command]
async fn model_start(app: AppHandle, id: String, bytes: u64) -> Result<String, String> {
    local(app, move |root, app| {
        app.state::<Transfers>().start_read(&root, &id, bytes)
    })
    .await
}

#[tauri::command]
async fn model_part(app: AppHandle, token: String, offset: u64) -> Result<Response, String> {
    app.state::<Transfers>()
        .next(&token, offset)
        .map(Response::new)
}

#[tauri::command]
fn abort_transfer(app: AppHandle, token: String) {
    app.state::<Transfers>().abort(&token);
}

#[tauri::command]
async fn model(app: AppHandle, id: String) -> Result<Response, String> {
    local(app, move |root, _| {
        projects::model(&root, &id).map(Response::new)
    })
    .await
}

#[tauri::command]
async fn image(app: AppHandle, id: String, output_id: String) -> Result<Response, String> {
    local(app, move |root, _| {
        let png = projects::artifact(&root, &id, &output_id, "render.png")?;
        std::fs::read(png)
            .map(Response::new)
            .map_err(|_| "无法读取图片。".into())
    })
    .await
}

#[derive(serde::Serialize)]
struct Installed {
    version: String,
}

#[tauri::command]
async fn detect(app: AppHandle) -> Result<Option<Installed>, String> {
    local(app, |root, _| {
        Ok(engine::detect(&root).map(|e| Installed { version: e.version }))
    })
    .await
}

#[tauri::command]
async fn install(app: AppHandle) -> Result<Installed, String> {
    local(app, |root, app| {
        let _guard = JOB.try_lock().map_err(|_| "请等待当前任务完成。")?;
        engine::install(&root, progress(app)).map(|e| Installed { version: e.version })
    })
    .await
}

#[tauri::command]
async fn render(
    app: AppHandle,
    id: String,
    camera: render::Camera,
    quality: String,
) -> Result<Output, String> {
    local(app, move |root, app| {
        let _guard = JOB.try_lock().map_err(|_| "请等待当前任务完成。")?;
        let engine = engine::detect(&root).ok_or("请先安装兼容的 Blender。")?;
        projects::export(&root, &id, quality.clone(), |model, output| {
            render::run(&engine.path, model, output, camera, &quality, progress(app))
        })
    })
    .await
}

#[tauri::command]
async fn reveal(app: AppHandle, id: String, output_id: Option<String>) -> Result<(), String> {
    local(app, move |root, _| {
        let dir = match output_id {
            Some(key) => projects::output_path(&root, &id, &key)?,
            None => projects::project_path(&root, &id)?,
        };
        match Command::new("/usr/bin/open").arg(dir).status() {
            Ok(status) if status.success() => Ok(()),
            _ => Err("无法打开本地目录。".into()),
        }
    })
    .await
}

#[tauri::command]
async fn open_blend(app: AppHandle, id: String, output_id: String) -> Result<(), String> {
    local(app, move |root, _| {
        let blend = projects::artifact(&root, &id, &output_id, "scene.blend")?;
        let engine = engine::detect(&root).ok_or("请先安装兼容的 Blender。")?;
        let mut child = Command::new(engine.path)
            .args(["--disable-autoexec", "--offline-mode"])
            .arg(blend)
            .spawn()
            .map_err(|_| "无法打开 Blender 工程。")?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
}

#[cfg(feature = "smoke")]
#[tauri::command]
fn finish_smoke(app: AppHandle, ok: bool, detail: String) {
    eprintln!("原生窗口验收：{detail}");
    app.exit(if ok { 0 } else { 1 });
}

fn main() {
    let builder = tauri::Builder::default().manage(Transfers::default());
    #[cfg(feature = "smoke")]
    let builder = builder
        .setup(|app| {
            let root = if let Some(dir) = std::env::var_os("STUDIO_TEST_KEEP") {
                let kept = tempfile::Builder::new()
                    .disable_cleanup(true)
                    .tempdir_in(dir)?;
                eprintln!("保留验收数据 {}", kept.path().display());
                kept
            } else {
                tempfile::tempdir()?
            };
            if let Some(runtime) = std::env::var_os("STUDIO_TEST_RUNTIME") {
                #[cfg(unix)]
                std::os::unix::fs::symlink(runtime, root.path().join("runtime"))?;
            }
            app.manage(root);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let space = std::env::var("STUDIO_TEST_SPACE").unwrap_or_default();
                let script = include_str!("../tests/window.js")
                    .replace("__TEST_SPACE__", &serde_json::to_string(&space).unwrap());
                webview.eval(script).unwrap();
            }
        });
    builder
        .invoke_handler(tauri::generate_handler![
            #[cfg(feature = "smoke")]
            finish_smoke,
            projects,
            network::staging_get,
            save_online,
            online_start,
            online_part,
            online_finish,
            model_start,
            model_part,
            abort_transfer,
            import_model,
            model,
            image,
            detect,
            install,
            render,
            reveal,
            open_blend,
        ])
        .run(tauri::generate_context!())
        .expect("工作室启动失败");
}
