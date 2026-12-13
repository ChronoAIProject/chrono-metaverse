use super::*;
use std::{io::Write, sync::Mutex};

struct Stream {
    token: String,
    file: fs::File,
    offset: u64,
    size: u64,
    title: Option<String>,
}

// 读写独立，允许在预览上个项目时导入新项目。令牌失效时不能续写其他任务。
#[derive(Default)]
pub struct Transfers {
    upload: Mutex<Option<Stream>>,
    download: Mutex<Option<Stream>>,
}

const INTERRUPTED: &str = "模型传输中断，请重试。";
impl Transfers {
    pub fn start_upload(
        &self,
        root: &Path,
        source: &str,
        name: &str,
        seq: u64,
        bytes: u64,
    ) -> Result<String, String> {
        if bytes == 0 || bytes > ONLINE_LIMIT {
            return Err("组合后的模型超过 896 MiB 或为空，请单独导入成员空间。".into());
        }
        let title = online_title(source, name, seq)?;
        let token = Uuid::new_v4().to_string();
        // 未命名临时文件在失败、取消、下次上传或进程退出时随句柄释放。
        let file = tempfile::tempfile_in(library(root)?).map_err(|_| STORAGE)?;
        *self.upload.lock().map_err(|_| STORAGE)? = Some(Stream {
            token: token.clone(),
            file,
            offset: 0,
            size: bytes,
            title: Some(title),
        });
        Ok(token)
    }

    pub fn append(&self, token: &str, offset: u64, block: &[u8]) -> Result<(), String> {
        let mut slot = self.upload.lock().map_err(|_| STORAGE)?;
        let upload = slot
            .as_mut()
            .filter(|s| s.token == token)
            .ok_or(INTERRUPTED)?;
        if block.is_empty()
            || block.len() > BLOCK
            || upload.offset != offset
            || offset + block.len() as u64 > upload.size
        {
            return Err(INTERRUPTED.into());
        }
        upload.file.write_all(block).map_err(|_| STORAGE)?;
        upload.offset += block.len() as u64;
        Ok(())
    }

    pub fn finish(&self, root: &Path, token: &str) -> Result<Project, String> {
        let mut upload = self
            .upload
            .lock()
            .map_err(|_| STORAGE)?
            .take_if(|s| s.token == token)
            .ok_or(INTERRUPTED)?;
        if upload.offset != upload.size || validate_file(&mut upload.file)? != upload.size {
            return Err(INTERRUPTED.into());
        }
        let base = library(root)?;
        let tmp = tempfile::tempdir_in(&base).map_err(|_| STORAGE)?;
        let mut out = fs::File::create_new(tmp.path().join("model.glb")).map_err(|_| STORAGE)?;
        if std::io::copy(&mut upload.file, &mut out).map_err(|_| STORAGE)? != upload.size {
            return Err(STORAGE.into());
        }
        fs::write(
            tmp.path().join("name.txt"),
            upload.title.ok_or(INTERRUPTED)?,
        )
        .map_err(|_| STORAGE)?;
        let id = Uuid::new_v4().to_string();
        let target = base.join(&id);
        fs::rename(tmp.path(), &target).map_err(|_| STORAGE)?;
        describe(&target, id)
    }

    pub fn start_read(&self, root: &Path, id: &str, size: u64) -> Result<String, String> {
        let mut file = fs::File::open(file(project_path(root, id)?.join("model.glb"))?)
            .map_err(|_| STORAGE)?;
        if validate_file(&mut file)? != size {
            return Err("模型大小已改变，请重新打开项目。".into());
        }
        let token = Uuid::new_v4().to_string();
        *self.download.lock().map_err(|_| STORAGE)? = Some(Stream {
            token: token.clone(),
            file,
            size,
            offset: 0,
            title: None,
        });
        Ok(token)
    }

    pub fn next(&self, token: &str, offset: u64) -> Result<Vec<u8>, String> {
        let mut slot = self.download.lock().map_err(|_| STORAGE)?;
        let input = slot
            .as_mut()
            .filter(|s| s.token == token && s.offset == offset)
            .ok_or(INTERRUPTED)?;
        let mut bytes = vec![0; BLOCK.min((input.size - offset) as usize)];
        input.file.read_exact(&mut bytes).map_err(|_| STORAGE)?;
        input.offset += bytes.len() as u64;
        if input.offset == input.size {
            slot.take();
        }
        Ok(bytes)
    }

    pub fn abort(&self, token: &str) {
        for slot in [&self.upload, &self.download] {
            if let Ok(mut stream) = slot.lock() {
                stream.take_if(|s| s.token == token);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "创建 693 MiB 的分块模型并回读，需要约 1.4 GiB 临时空间"]
    fn large_model_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let t = Transfers::default();
        let size = 693 * 1024 * 1024;
        let mut header = DEMO.to_vec();
        let json_len = u32::from_le_bytes(header[12..16].try_into().unwrap()) as usize;
        header[8..12].copy_from_slice(&(size as u32).to_le_bytes());
        let bin_len = (size - json_len - 28) as u32;
        header[20 + json_len..24 + json_len].copy_from_slice(&bin_len.to_le_bytes());
        let token = t
            .start_upload(root, "test-id", "大文件", 1, size as u64)
            .unwrap();
        let mut data = vec![0; BLOCK];
        for offset in (0..size).step_by(BLOCK) {
            data.fill((offset / BLOCK) as u8);
            if offset == 0 {
                data[..header.len()].copy_from_slice(&header);
            }
            t.append(&token, offset as u64, &data[..BLOCK.min(size - offset)])
                .unwrap();
        }
        let p = t.finish(root, &token).unwrap();
        assert_eq!(p.bytes, size as u64);
        assert!(import(root, &project_path(root, &p.id).unwrap().join("model.glb")).is_err());
        let read = t.start_read(root, &p.id, p.bytes).unwrap();
        for offset in (0..size).step_by(BLOCK) {
            let block = t.next(&read, offset as u64).unwrap();
            assert_eq!(block.len(), BLOCK.min(size - offset));
            assert_eq!(block.last(), Some(&((offset / BLOCK) as u8)));
        }
    }

    #[test]
    fn sequential_transfer_validates_before_publication() {
        let t = Transfers::default();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let begin = |size| t.start_upload(root, "test-id", "测试", 3, size);
        assert!(begin(ONLINE_LIMIT + 1).is_err());
        let bytes = DEMO.len() as u64;
        let aborted = begin(bytes).unwrap();
        t.append(&aborted, 0, &DEMO[..10]).unwrap();
        t.abort(&aborted);
        assert!(t.finish(root, &aborted).is_err());
        let bad = begin(20).unwrap();
        t.append(&bad, 0, &[0; 20]).unwrap();
        assert!(t.finish(root, &bad).is_err());
        assert_eq!(list(root).unwrap().len(), 1);
        let token = begin(bytes).unwrap();
        assert!(t.append(&aborted, 0, DEMO).is_err());
        assert!(t.append(&token, 1, DEMO).is_err());
        t.append(&token, 0, &DEMO[..10]).unwrap();
        t.append(&token, 10, &DEMO[10..]).unwrap();
        let p = t.finish(root, &token).unwrap();
        let read = t.start_read(root, &p.id, bytes).unwrap();
        assert_eq!(t.next(&read, 0).unwrap(), DEMO);
        assert!(t.next(&read, 0).is_err());
    }
}
