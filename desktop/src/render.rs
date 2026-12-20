//! 离线渲染。调用方提供已校验的本地模型和独占的临时输出目录，成功后再发布。
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, Stdio},
};

const SCRIPT: &str = include_str!("../scripts/render.py");

#[derive(Deserialize, Serialize)]
pub struct Camera {
    pub position: [f64; 3],
    pub target: [f64; 3],
    /// Three.js 垂直视角，单位为度。
    pub fov: f64,
}

impl Camera {
    fn validate(&self) -> Result<(), String> {
        let distance = self
            .position
            .iter()
            .zip(self.target)
            .map(|(a, b)| (a - b).powi(2))
            .sum::<f64>()
            .sqrt();
        if !(1.0..=170.0).contains(&self.fov)
            || !(1e-6..=1e8).contains(&distance)
            || self
                .position
                .iter()
                .chain(&self.target)
                .any(|n| !n.is_finite() || n.abs() > 1e8)
        {
            return Err("镜头位置或视角无效，请复位后重试。".into());
        }
        Ok(())
    }
}

fn settings(quality: &str) -> Result<(u32, u32, u32), String> {
    match quality {
        "draft" => Ok((640, 360, 8)),
        "hd" => Ok((1920, 1080, 32)),
        "uhd" => Ok((3840, 2160, 64)),
        _ => Err("请选择有效的输出画质。".into()),
    }
}

fn check_output(output: &Path, width: u32, height: u32) -> Result<(), String> {
    let mut header = [0; 24];
    File::open(output.join("render.png"))
        .and_then(|mut f| f.read_exact(&mut header))
        .map_err(|_| "未生成完整的渲染图片。")?;
    if &header[..8] != b"\x89PNG\r\n\x1a\n"
        || &header[12..16] != b"IHDR"
        || header[16..20] != width.to_be_bytes()
        || header[20..24] != height.to_be_bytes()
    {
        return Err("渲染图片的格式或尺寸有误。".into());
    }
    let mut magic = [0; 7];
    File::open(output.join("scene.blend"))
        .and_then(|mut f| f.read_exact(&mut magic))
        .map_err(|_| "未生成 Blender 工程。")?;
    if &magic != b"BLENDER" {
        return Err("Blender 工程格式有误。".into());
    }
    Ok(())
}

pub fn run(
    executable: &Path,
    model: &Path,
    output: &Path,
    camera: Camera,
    quality: &str,
    report: impl Fn(String),
) -> Result<(), String> {
    camera.validate()?;
    let (width, height, samples) = settings(quality)?;
    let model = model
        .canonicalize()
        .map_err(|_| "找不到模型，请重新导入。")?;
    let output = output.canonicalize().map_err(|_| "无法访问输出目录。")?;
    for name in ["scene.blend", "render.png"] {
        if output.join(name).symlink_metadata().is_ok() {
            return Err("输出目录已有文件，请重新导出。".into());
        }
    }

    // 脚本和参数分开写入私有临时目录，模型名称不会被解释为命令或 Python 代码。
    let work = tempfile::tempdir().map_err(|_| "无法创建渲染工作目录。")?;
    let request = serde_json::json!({
        "model": model, "output": output, "camera": camera,
        "width": width, "height": height, "samples": samples,
    });
    let script = work.path().join("render.py");
    fs::write(&script, SCRIPT)
        .and_then(|()| fs::write(work.path().join("request.json"), request.to_string()))
        .map_err(|_| "无法写入渲染参数，请检查可用磁盘空间。")?;

    report("正在启动 Blender".into());
    let mut child = Command::new(executable)
        .current_dir(work.path())
        .env("BLENDER_USER_RESOURCES", work.path())
        .args([
            "--background",
            "--factory-startup",
            "--disable-autoexec",
            "--offline-mode",
            "--python-exit-code",
            "1",
            "--python",
        ])
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Blender 启动失败，请重新检测引擎。{e}"))?;

    // 阻塞读取脚本发出的阶段通知，仅把已知状态传给界面。
    let mut stage = "启动";
    let stream = BufReader::new(child.stdout.take().expect("已设置子进程输出管道"));
    for line in stream.split(b'\n').map_while(Result::ok) {
        stage = match line.as_slice() {
            b"CHRONO_IMPORT" => "导入模型",
            b"CHRONO_RENDER" => "用 Cycles 渲染",
            b"CHRONO_SAVE" => "保存工程",
            _ => continue,
        };
        report(format!("正在{stage}"));
    }
    let status = child.wait().map_err(|e| format!("无法获取渲染结果。{e}"))?;
    if !status.success() {
        return Err(format!(
            "Blender 在{stage}时退出，请检查模型和可用磁盘空间后重试。"
        ));
    }
    check_output(&output, width, height)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn camera() -> Camera {
        Camera {
            position: [3.0, 2.0, 4.0],
            target: [0.0; 3],
            fov: 40.0,
        }
    }

    #[test]
    fn validates_camera_and_limits_render_cost() {
        assert!(camera().validate().is_ok());
        assert!(Camera {
            fov: f64::NAN,
            ..camera()
        }
        .validate()
        .is_err());
        assert!(Camera {
            target: [f64::INFINITY, 0.0, 0.0],
            ..camera()
        }
        .validate()
        .is_err());
        assert!(Camera {
            position: [0.0; 3],
            ..camera()
        }
        .validate()
        .is_err());
        assert_eq!(settings("draft").unwrap(), (640, 360, 8));
        assert_eq!(settings("hd").unwrap(), (1920, 1080, 32));
        assert_eq!(settings("uhd").unwrap(), (3840, 2160, 64));
        assert!(settings("custom").is_err());
    }

    #[test]
    fn preserves_existing_files_and_rejects_partial_outputs() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("render.png");
        fs::write(&file, b"old").unwrap();
        assert!(check_output(dir.path(), 640, 360).is_err());
        let err = run(
            Path::new("missing"),
            &file,
            dir.path(),
            camera(),
            "draft",
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("已有文件"));
        assert_eq!(fs::read(&file).unwrap(), b"old");
    }

    #[test]
    #[ignore = "需通过 BLENDER_BIN 指定本机 Blender 的可执行文件绝对路径"]
    fn renders_and_reopens_moved_project() {
        let engine = std::env::var("BLENDER_BIN").unwrap();
        let work = tempfile::tempdir().unwrap();
        let staging = work.path().join("创建中");
        let saved = work.path().join("本地 导出");
        let copy = work.path().join("导入 '样例'.glb");
        fs::create_dir(&staging).unwrap();
        fs::write(&copy, b"broken GLB").unwrap();
        let err = run(
            Path::new(&engine),
            &copy,
            &staging,
            camera(),
            "draft",
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("导入模型"));
        assert!(staging.read_dir().unwrap().next().is_none());

        // 自建带贴图的模型，无需网络或机器上的已有素材。
        let status = Command::new(&engine)
            .args([
                "--background",
                "--factory-startup",
                "--disable-autoexec",
                "--offline-mode",
                "--python-exit-code",
                "1",
                "--python-expr",
                r#"
import bpy, sys
cube = bpy.data.objects['Cube']
mat = bpy.data.materials.new('方块')
mat.use_nodes = True
tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
tex.image = bpy.data.images.new('橙色', 8, 8)
tex.image.generated_color = (0.93, 0.11, 0.055, 1)
tex.image.pack()
mat.node_tree.links.new(tex.outputs[0], mat.node_tree.nodes['Principled BSDF'].inputs[0])
cube.data.materials.clear()
cube.data.materials.append(mat)
bpy.ops.export_scene.gltf(filepath=sys.argv[-1], use_selection=True)
"#,
                "--",
            ])
            .arg(&copy)
            .status()
            .unwrap();
        assert!(status.success());
        run(
            Path::new(&engine),
            &copy,
            &staging,
            camera(),
            "draft",
            |s| println!("{s}"),
        )
        .unwrap();
        fs::remove_file(copy).unwrap();
        fs::rename(staging, &saved).unwrap();
        check_output(&saved, 640, 360).unwrap();
        assert!(check_output(&saved, 1920, 1080).is_err());
        let status = Command::new(engine)
            .args([
                "--background",
                "--factory-startup",
                "--disable-autoexec",
                "--offline-mode",
            ])
            .arg(saved.join("scene.blend"))
            .args([
                "--python-exit-code",
                "1",
                "--python-expr",
                r#"
import bpy, math
from mathutils import Vector
scene = bpy.context.scene
assert scene.render.filepath == '//render.png'
assert scene.cycles.device == 'CPU'
assert (scene.camera.location - Vector((3,-4,2))).length < 1e-5
assert abs(math.degrees(scene.camera.data.angle_y) - 40) < 0.001
from bpy_extras.object_utils import world_to_camera_view
p = world_to_camera_view(scene, scene.camera, Vector((0,0,0)))
assert abs(p.x - 0.5) < 1e-5 and abs(p.y - 0.5) < 1e-5 and p.z > 0
images = [i for i in bpy.data.images if i.source == 'FILE']
assert images and all(i.packed_file for i in images)
"#,
            ])
            .status()
            .unwrap();
        assert!(status.success());
    }
}
