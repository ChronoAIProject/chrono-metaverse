use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::SystemTime,
};
use uuid::Uuid;

const DEMO: &[u8] = include_bytes!("../assets/studio.glb");
const LIMIT: u64 = 256 * 1024 * 1024;
const STORAGE: &str = "本地项目读写失败，请检查磁盘空间和目录权限。";
const INVALID: &str = "模型不完整或格式不支持，请导出带内嵌资源的 GLB 2.0 文件。";

#[derive(Serialize, Deserialize)]
pub struct Output {
    pub id: String,
    pub quality: String,
    pub created: u64,
}

#[derive(Serialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub bytes: u64,
    pub outputs: Vec<Output>,
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

fn directory(path: PathBuf) -> Result<PathBuf, String> {
    match path.symlink_metadata() {
        Ok(m) if m.is_dir() => Ok(path),
        _ => Err("找不到本地目录，请重新打开项目。".into()),
    }
}

fn file(path: PathBuf) -> Result<PathBuf, String> {
    match path.symlink_metadata() {
        Ok(m) if m.is_file() => Ok(path),
        _ => Err("文件不可用，请重新导入或生成。".into()),
    }
}

fn library(root: &Path) -> Result<PathBuf, String> {
    let base = root.join("projects");
    fs::create_dir_all(&base).map_err(|_| STORAGE)?;
    directory(base)
}

pub fn project_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    if id != "demo" && !valid_id(id) {
        return Err("项目编号无效。".into());
    }
    directory(library(root)?.join(id))
}

pub fn output_path(root: &Path, id: &str, output_id: &str) -> Result<PathBuf, String> {
    if !valid_id(output_id) {
        return Err("输出编号无效。".into());
    }
    directory(project_path(root, id)?.join(output_id))
}

pub fn artifact(root: &Path, id: &str, output_id: &str, name: &str) -> Result<PathBuf, String> {
    file(output_path(root, id, output_id)?.join(name))
}

fn validate(bytes: &[u8]) -> Result<(), String> {
    let glb = gltf::binary::Glb::from_slice(bytes).map_err(|_| INVALID)?;
    if glb.header.length as usize != bytes.len() {
        return Err(INVALID.into());
    }
    let json: gltf::json::Root = serde_json::from_slice(&glb.json).map_err(|_| INVALID)?;
    if json.buffers.iter().any(|b| b.uri.is_some()) || json.images.iter().any(|i| i.uri.is_some()) {
        return Err("请把纹理和缓冲区嵌入 GLB 的二进制区后重新导入。".into());
    }
    let doc = gltf::Document::from_json(json).map_err(|_| INVALID)?;
    let bin = glb.bin.ok_or(INVALID)?;
    if doc.buffers().len() != 1
        || doc.buffers().any(|b| b.length() > bin.len())
        || doc
            .views()
            .any(|v| v.offset().saturating_add(v.length()) > bin.len())
        || doc.meshes().next().is_none()
        || doc.scenes().next().is_none()
    {
        return Err(INVALID.into());
    }
    Ok(())
}

fn read_model(path: &Path) -> Result<Vec<u8>, String> {
    let source = fs::File::open(file(path.to_owned())?).map_err(|_| STORAGE)?;
    let mut bytes = Vec::new();
    source
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| STORAGE)?;
    if bytes.len() as u64 > LIMIT {
        return Err("单个模型不能超过 256 MiB，请先简化模型。".into());
    }
    validate(&bytes)?;
    Ok(bytes)
}

pub fn model(root: &Path, id: &str) -> Result<Vec<u8>, String> {
    read_model(&project_path(root, id)?.join("model.glb"))
}

fn describe(dir: &Path, id: String) -> Result<Project, String> {
    let name = fs::read_to_string(file(dir.join("name.txt"))?).map_err(|_| STORAGE)?;
    let bytes = file(dir.join("model.glb"))?
        .metadata()
        .map_err(|_| STORAGE)?
        .len();
    let mut outputs = Vec::new();
    for entry in fs::read_dir(dir).map_err(|_| STORAGE)?.flatten() {
        let key = entry.file_name().to_string_lossy().into_owned();
        if !valid_id(&key) || directory(entry.path()).is_err() {
            continue;
        }
        let Ok(meta) = file(entry.path().join("output.json")) else {
            continue;
        };
        if let Some(item) = fs::read(meta)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Output>(&bytes).ok())
            .filter(|o| {
                o.id == key
                    && file(entry.path().join("render.png")).is_ok()
                    && file(entry.path().join("scene.blend")).is_ok()
            })
        {
            outputs.push(item);
        }
    }
    outputs.sort_by_key(|o| std::cmp::Reverse(o.created));
    Ok(Project {
        id,
        name,
        bytes,
        outputs,
    })
}

fn save(root: &Path, id: &str, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let base = library(root)?;
    let tmp = tempfile::tempdir_in(&base).map_err(|_| STORAGE)?;
    fs::write(tmp.path().join("model.glb"), bytes).map_err(|_| STORAGE)?;
    fs::write(tmp.path().join("name.txt"), name).map_err(|_| STORAGE)?;
    let target = base.join(id);
    fs::rename(tmp.path(), &target).map_err(|_| STORAGE)?;
    Ok(target)
}

pub fn import(root: &Path, source: &Path) -> Result<Project, String> {
    let bytes = read_model(source)?;
    let name = source
        .file_stem()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名项目");
    let id = Uuid::new_v4().to_string();
    let path = save(root, &id, name, &bytes)?;
    describe(&path, id)
}

pub fn list(root: &Path) -> Result<Vec<Project>, String> {
    let base = library(root)?;
    if !base.join("demo").try_exists().map_err(|_| STORAGE)? {
        save(root, "demo", "松影会客厅", DEMO)?;
    }
    let mut projects = Vec::new();
    for entry in fs::read_dir(base).map_err(|_| STORAGE)?.flatten() {
        let id = entry.file_name().to_string_lossy().into_owned();
        if let Ok(project) = project_path(root, &id).and_then(|path| describe(&path, id)) {
            projects.push(project);
        }
    }
    projects
        .sort_by(|a, b| (a.id != "demo", &a.name, &a.id).cmp(&(b.id != "demo", &b.name, &b.id)));
    Ok(projects)
}

// 渲染只接触刚经校验的快照。原件被修改或移走都不会改变正在导出的内容。
pub fn export(
    root: &Path,
    id: &str,
    quality: String,
    run: impl FnOnce(&Path, &Path) -> Result<(), String>,
) -> Result<Output, String> {
    let project = project_path(root, id)?;
    let input = tempfile::tempdir_in(&project).map_err(|_| STORAGE)?;
    let snapshot = input.path().join("source.glb");
    fs::write(&snapshot, model(root, id)?).map_err(|_| STORAGE)?;
    let out = tempfile::tempdir_in(&project).map_err(|_| STORAGE)?;
    run(&snapshot, out.path())?;
    let item = Output {
        id: Uuid::new_v4().to_string(),
        quality,
        created: SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    };
    let json = serde_json::to_vec(&item).map_err(|_| STORAGE)?;
    fs::write(out.path().join("output.json"), json).map_err(|_| STORAGE)?;
    fs::rename(out.path(), project.join(&item.id)).map_err(|_| STORAGE)?;
    Ok(item)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_import_is_a_copy_and_survives_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let demo = list(root).unwrap();
        assert_eq!(demo.len(), 1);
        assert_eq!(model(root, "demo").unwrap(), DEMO);
        let source = root.join("新项目.glb");
        fs::write(&source, DEMO).unwrap();
        let saved = import(root, &source).unwrap();
        assert_eq!(saved.name, "新项目");
        assert_eq!(fs::read(&source).unwrap(), DEMO);
        fs::remove_file(source).unwrap();
        assert_eq!(list(root).unwrap().len(), 2);
        assert_eq!(model(root, &saved.id).unwrap(), DEMO);
    }

    #[test]
    fn rejects_external_resources_and_partial_files_before_saving() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("bad.glb");
        let mut glb = gltf::binary::Glb::from_slice(DEMO).unwrap();
        let mut json: serde_json::Value = serde_json::from_slice(&glb.json).unwrap();
        json["images"] = serde_json::json!([{"uri":"https://example.org/external.jpg"}]);
        glb.json = serde_json::to_vec(&json).unwrap().into();
        fs::write(&source, glb.to_vec().unwrap()).unwrap();
        assert!(import(dir.path(), &source).err().unwrap().contains("嵌入"));
        fs::write(&source, &DEMO[..50]).unwrap();
        assert!(import(dir.path(), &source).is_err());
        assert_eq!(list(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn fails_closed_on_invalid_ids_and_symbolic_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        list(root).unwrap();
        assert!(model(root, "../demo").is_err());
        assert!(output_path(root, "demo", "..").is_err());
        #[cfg(unix)]
        {
            let key = Uuid::new_v4().to_string();
            std::os::unix::fs::symlink(root, library(root).unwrap().join(&key)).unwrap();
            assert!(project_path(root, &key).is_err());
        }
    }

    #[test]
    fn only_publishes_successful_exports_and_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        list(root).unwrap();
        let draft = |fail| {
            export(root, "demo", "draft".into(), |input, out| {
                assert_eq!(fs::read(input).unwrap(), DEMO);
                fs::write(out.join("render.png"), b"png").unwrap();
                if fail {
                    return Err("中断".into());
                }
                fs::write(out.join("scene.blend"), b"blend").unwrap();
                Ok(())
            })
        };
        assert!(draft(true).is_err());
        assert_eq!(
            fs::read_dir(project_path(root, "demo").unwrap())
                .unwrap()
                .count(),
            2
        );
        assert_ne!(draft(false).unwrap().id, draft(false).unwrap().id);
        assert_eq!(list(root).unwrap()[0].outputs.len(), 2);
    }
}
