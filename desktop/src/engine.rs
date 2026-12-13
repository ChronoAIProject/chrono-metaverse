//! 只执行签名有效的 Blender。下载地址、版本和摘要均由宿主固定。
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug)]
pub struct Engine {
    pub path: PathBuf,
    pub version: String,
}

const VERSION: &str = "4.5.17";

fn runtime_app(root: &Path) -> PathBuf {
    root.join("runtime").join(format!("Blender-{VERSION}.app"))
}

fn compatible_version(output: &str) -> Option<String> {
    let mut words = output.lines().next()?.split_whitespace();
    if words.next()? != "Blender" {
        return None;
    }
    let version = words.next()?;
    let mut parts = version.split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some() || !matches!((major, minor), (4, 5) | (5, _)) {
        return None;
    }
    Some(version.to_owned())
}

fn probe(app: &Path) -> Option<Engine> {
    let path = app.join("Contents/MacOS/Blender");
    if !path.is_file() || path.is_symlink() {
        return None;
    }
    let signature = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(r#"-R=anchor apple generic and identifier "org.blenderfoundation.blender" and certificate leaf[subject.OU] = "68UA947AUU""#)
        .arg(app)
        .output()
        .ok()?;
    if !signature.status.success() {
        return None;
    }
    let output = Command::new(&path).arg("--version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let version = compatible_version(std::str::from_utf8(&output.stdout).ok()?)?;
    Some(Engine { path, version })
}

pub fn detect(root: &Path) -> Option<Engine> {
    probe(Path::new("/Applications/Blender.app"))
        .or_else(|| {
            let home = PathBuf::from(std::env::var_os("HOME")?);
            probe(&home.join("Applications/Blender.app"))
        })
        .or_else(|| probe(&runtime_app(root)))
}

pub fn install(root: &Path, report: impl Fn(String)) -> Result<Engine, String> {
    if let Some(engine) = detect(root) {
        return Ok(engine);
    }
    if !cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        return Err("自动安装仅支持 Apple 芯片 Mac。".into());
    }
    download_and_install(root, report)
}

// 来源 https://download.blender.org/release/Blender4.5/blender-4.5.17.sha256
const SHA256: &str = "42e93c32d8c7a2eff057139de332fbab029ba21d08163b14269e7c342163e406";
fn verify_image(image: &Path) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    let mut input = std::fs::File::open(image).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, &mut hash).map_err(|e| e.to_string())?;
    if format!("{:x}", hash.finalize()) != SHA256 {
        return Err("Blender 安装包校验失败，请重新下载。".into());
    }
    Ok(())
}

fn run(command: &mut Command, message: &str) -> Result<(), String> {
    let output = command.output().map_err(|e| format!("{message}（{e}）"))?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr);
        return Err(format!("{message}（{}）", reason.trim()));
    }
    Ok(())
}

fn download_and_install(root: &Path, report: impl Fn(String)) -> Result<Engine, String> {
    let runtime = root.join("runtime");
    std::fs::create_dir_all(&runtime).map_err(|e| format!("无法创建引擎目录（{e}）"))?;
    if runtime.is_symlink() {
        return Err("引擎目录不能是符号链接。".into());
    }
    // 镜像和解包目录都在同一文件系统，成功后再把 .app 原子移入正式位置。
    let temp = tempfile::tempdir_in(&runtime).map_err(|e| e.to_string())?;
    let image = temp.path().join("Blender.dmg");
    let mount = temp.path().join("mount");
    let staged = temp.path().join("Blender.app");
    let url = format!(
        "https://download.blender.org/release/Blender4.5/blender-{VERSION}-macos-arm64.dmg"
    );
    report(format!("正在下载 Blender {VERSION} LTS（约 312 MB）"));
    run(
        Command::new("/usr/bin/curl")
            .args([
                "-q",
                "--fail",
                "--location",
                "--proto",
                "=https",
                "--silent",
                "--show-error",
                "--connect-timeout",
                "20",
                "--max-time",
                "1800",
                "--max-filesize",
                "311552366",
                "--output",
            ])
            .arg(&image)
            .arg(url),
        "下载失败，请检查网络和磁盘空间后重试",
    )?;
    report("正在校验安装包".into());
    verify_image(&image)?;
    report("正在解包 Blender".into());
    run(
        Command::new("/usr/bin/hdiutil")
            .args(["attach", "-readonly", "-nobrowse", "-mountpoint"])
            .arg(&mount)
            .arg(&image),
        "无法挂载安装包",
    )?;
    let copy = run(
        Command::new("/usr/bin/ditto")
            .arg(mount.join("Blender.app"))
            .arg(&staged),
        "复制 Blender 失败，请检查磁盘空间",
    );
    // 即使复制失败，也先弹出只读镜像。
    run(
        Command::new("/usr/bin/hdiutil").arg("detach").arg(&mount),
        "无法弹出安装包",
    )?;
    copy?;
    report("正在验证 Blender 签名和版本".into());
    let engine = probe(&staged)
        .filter(|e| e.version == VERSION)
        .ok_or("Blender 签名或版本校验失败。")?;
    let app = runtime_app(root);
    if app.exists() && probe(&app).is_none() {
        // 保留无法启动的旧安装，避免清除用户手动放入的其他内容。
        let backup = tempfile::Builder::new()
            .prefix("backup-")
            .tempdir_in(&runtime)
            .map_err(|e| e.to_string())?
            .keep();
        std::fs::rename(&app, backup.join("Blender.app")).map_err(|e| e.to_string())?;
    }
    std::fs::rename(staged, &app).map_err(|e| format!("无法保存引擎（{e}）"))?;
    Ok(Engine {
        path: app.join("Contents/MacOS/Blender"),
        version: engine.version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_compatible_versions() {
        assert_eq!(
            compatible_version("Blender 4.5.17 LTS\n build date").as_deref(),
            Some(VERSION)
        );
        assert_eq!(
            compatible_version("Blender 5.1.2").as_deref(),
            Some("5.1.2")
        );
        for output in [
            "Blender 4.4.9",
            "Blender 6.1.0",
            "Blender 5.2",
            "Unknown 4.5.17",
            "Blender 4.5.x",
        ] {
            assert_eq!(compatible_version(output), None);
        }
    }

    #[test]
    fn rejects_bad_image_and_unsigned_engine() {
        let temp = tempfile::tempdir().unwrap();
        let app = runtime_app(temp.path());
        let dir = app.join("Contents/MacOS");
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("Blender");
        std::fs::write(&exe, b"invalid").unwrap();
        assert!(verify_image(&exe).is_err());
        assert!(probe(&app).is_none());
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    #[test]
    #[ignore = "联网下载约 312 MB 并挂载官方镜像"]
    fn installs_official_blender() {
        let temp = tempfile::tempdir().unwrap();
        let engine = download_and_install(temp.path(), |s| println!("{s}")).unwrap();
        assert_eq!(engine.version, VERSION);
        assert_eq!(engine.path, probe(&runtime_app(temp.path())).unwrap().path);
    }
}
