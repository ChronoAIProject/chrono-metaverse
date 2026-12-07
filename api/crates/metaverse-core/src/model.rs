//! 数据模型（设计第 4、5 节和 6.4）。
//!
//! 字段名与 MongoDB 文档、接口 JSON 一致（小驼峰，`_id` 为主键）。时间一律是
//! [`Timestamp`]（RFC 3339 字符串）。这里只描述形状，不涉及存取；存取在接口服务
//! 的 `repo/` 里，并且必须带授权凭据。
//!
//! 这里的类型都是**存储文档**，反序列化时容忍未知字段：滚动更新时新旧副本同时运行，
//! 迁移按"先扩后收"进行（设计 13.1），旧副本必须能读新副本写入的文档。
//! 调用方提交的内容（形状、操作、物件和锚点记录）则拒绝未知字段，见各自的模块。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::grid::GridBox;
use crate::ids::{is_object_id, is_subject_id};
use crate::scope::PathScope;
use crate::Timestamp;

// ---------------------------------------------------------------------------
// 主人（设计 9.2）
// ---------------------------------------------------------------------------

/// 主人类型：显式记录，不能从编号去猜它是不是组织。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OwnerKind {
    Person,
    Org,
}

/// 资源归哪个 NyxID 主体。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Owner {
    pub kind: OwnerKind,
    pub id: String,
}

impl Owner {
    pub fn person(id: impl Into<String>) -> Self {
        Self {
            kind: OwnerKind::Person,
            id: id.into(),
        }
    }

    pub fn org(id: impl Into<String>) -> Self {
        Self {
            kind: OwnerKind::Org,
            id: id.into(),
        }
    }

    pub fn is_valid(&self) -> bool {
        is_subject_id(&self.id)
    }
}

/// 组织空间创建时的核验依据。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceBasis {
    /// 调用者就是组织本身（组织的 agent key，令牌 sub 等于组织编号）。
    OrgSubject,
    /// 调用者经 NyxID 组织授权接口确认是该组织的 admin。
    OrgAdmin,
    /// 部署配置种子（运维行为，设计 9.2）：接口服务启动时按部署配置（`METAVERSE_DEMO_SEED`）
    /// 建的演示空间。没有调用者，核验人固定是 [`OPERATOR_SEED_SUBJECT`]，主人只能是配置里写的组织。
    /// 依据是"部署这套服务的组织 admin 写进了部署配置"（chrono-cd 里改应用规格要求组织 admin）。
    OperatorSeed,
}

/// 部署配置种子的核验人（`ownerEvidence.verifiedBy`）和它发起的任务、提交的 `actor.sub`。
/// 带 `:`，不可能是 NyxID 的主体编号，所以不会和真实调用者混淆。
pub const OPERATOR_SEED_SUBJECT: &str = "system:demo-seed";

/// 组织归属证据（与 CMA `OrganizationOwnershipEvidence` 对应），创建后只读。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerEvidence {
    /// NyxID 签发方。
    pub issuer: String,
    pub org_id: String,
    /// 核验时的调用者 sub。
    pub verified_by: String,
    pub verified_at: Timestamp,
    pub basis: EvidenceBasis,
    /// 核验时查到的角色；`basis = org_subject` 时为空。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_at_verification: Option<OrgRole>,
}

/// NyxID 组织角色。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrgRole {
    Admin,
    Member,
    Viewer,
}

// ---------------------------------------------------------------------------
// 空间（设计 4.1）
// ---------------------------------------------------------------------------

/// 空间和组合的可见性。新建时默认凭分享令牌查看，显式选择 `public` 可允许匿名查看。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Visibility {
    #[default]
    Unlisted,
    Public,
}

/// 分享令牌记录：库里只存哈希。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareTokenRecord {
    pub id: String,
    /// `sha256(令牌原文)` 的小写十六进制。
    pub hash: String,
    pub created_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoked_at: Option<Timestamp>,
}

/// 坐标系：首次导入扫描时固定，之后不变。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub fixed_at: Timestamp,
    pub reference_scan: String,
}

/// 时间线最新位置。新空间的 `seq` 是 0，第一次提交是 1。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Head {
    pub seq: u64,
    pub at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit_id: Option<String>,
}

/// 区域类型：实体区（扫描生成）或虚拟区（扩展）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RegionKind {
    Physical,
    Virtual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub id: String,
    pub kind: RegionKind,
    pub boxes: Vec<GridBox>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// 虚拟区内划出的一块范围，可以单独授权（经 NyxID 操作范围按 `plot_id` 限制）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plot {
    pub id: String,
    pub region_id: String,
    pub boxes: Vec<GridBox>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// 区域和地块的整体校验：编号唯一、地块落在所属的虚拟区内。
pub fn validate_layout(regions: &[Region], plots: &[Plot]) -> Result<(), String> {
    let mut region_ids = BTreeMap::new();
    for region in regions {
        if !is_object_id(&region.id) || region.boxes.is_empty() || region.boxes.len() > 64 {
            return Err(format!("区域 {} 的编号或盒子数不合法", region.id));
        }
        if region_ids.insert(region.id.as_str(), region).is_some() {
            return Err(format!("区域编号重复：{}", region.id));
        }
    }
    let mut plot_ids = BTreeMap::new();
    for plot in plots {
        if !is_object_id(&plot.id) || plot.boxes.is_empty() || plot.boxes.len() > 64 {
            return Err(format!("地块 {} 的编号或盒子数不合法", plot.id));
        }
        if plot_ids.insert(plot.id.as_str(), ()).is_some() {
            return Err(format!("地块编号重复：{}", plot.id));
        }
        let region = region_ids
            .get(plot.region_id.as_str())
            .ok_or_else(|| format!("地块 {} 所属的区域不存在", plot.id))?;
        if region.kind != RegionKind::Virtual {
            return Err(format!("地块 {} 必须划在虚拟区内", plot.id));
        }
        if !plot
            .boxes
            .iter()
            .all(|b| crate::grid::covered_by(b, &region.boxes))
        {
            return Err(format!("地块 {} 超出了所属区域", plot.id));
        }
    }
    Ok(())
}

/// 空间样式的材质外观配方。样式只描述渲染偏好，不改变空间几何数据。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SpaceStyleLook {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strip_textures: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub structure_color: Option<[u8; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_color: Option<[u8; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tint: Option<[u8; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roughness: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metalness: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wireframe: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlit: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_color: Option<String>,
}

/// 命名样式可独立选择的内容图层。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub enum StyleLayer {
    Scan,
    Rebuilt,
    Ext,
}

/// 命名样式可显示的物件类别，不影响体素区块。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub enum StyleEntityKind {
    Structure,
    Object,
}

/// 一个空间可命名的样式定义。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SpaceStyleSpec {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swatch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rebuilt_style: Option<String>,
    /// 显式选择图层时显示完整图层；省略时保持旧模式的区域投影。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_layers: Option<Vec<StyleLayer>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter_kinds: Option<Vec<StyleEntityKind>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lighting: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look: Option<SpaceStyleLook>,
    /// 公开的结构化扩展元数据，支持对象、数组、字符串、布尔、有限数值和空值；空对象省略。
    /// 每个样式最多 16384 字节紧凑 `JSON`、256 个对象成员与数组元素，根对象为第零层，最大深度为 8。
    /// 键名为 1–128 字节，禁止点、美元符号、控制字符及原型保留名；整数绝对值不超过 9007199254740991。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extensions: BTreeMap<String, Value>,
}

/// 单个样式扩展的容量边界；根对象深度为零，条目计入所有对象成员与数组元素。
pub const MAX_STYLE_EXTENSION_DEPTH: usize = 8;
pub const MAX_STYLE_EXTENSION_ENTRIES: usize = 256;
pub const MAX_STYLE_EXTENSION_BYTES: usize = 16 * 1024;
pub const MAX_STYLE_EXTENSION_KEY_BYTES: usize = 128;

fn validate_style_extension_key(key: &str) -> Result<(), String> {
    if key.is_empty()
        || key.len() > MAX_STYLE_EXTENSION_KEY_BYTES
        || key.contains(['.', '$'])
        || key.chars().any(char::is_control)
        || matches!(key, "__proto__" | "prototype" | "constructor")
    {
        return Err("扩展键名必须为 1–128 字节，不能含点、美元符号、控制字符或原型保留名".into());
    }
    Ok(())
}

fn validate_style_extension_value(
    value: &Value,
    depth: usize,
    entries: &mut usize,
) -> Result<(), String> {
    *entries += 1;
    if depth > MAX_STYLE_EXTENSION_DEPTH || *entries > MAX_STYLE_EXTENSION_ENTRIES {
        return Err("扩展最多嵌套 8 层，所有对象成员与数组元素合计不能超过 256 条".into());
    }
    match value {
        Value::Object(object) => {
            for (key, value) in object {
                validate_style_extension_key(key)?;
                validate_style_extension_value(value, depth + 1, entries)?;
            }
        }
        Value::Array(values) => {
            for value in values {
                validate_style_extension_value(value, depth + 1, entries)?;
            }
        }
        Value::Number(number) => {
            let finite = number.as_f64().filter(|value| value.is_finite());
            if finite
                .is_none_or(|value| value.fract() == 0.0 && value.abs() > 9_007_199_254_740_991.0)
            {
                return Err("扩展数值必须有限，整数必须在正负 9007199254740991 以内".into());
            }
        }
        _ => {}
    }
    Ok(())
}

fn validate_style_extensions(extensions: &BTreeMap<String, Value>) -> Result<(), String> {
    let mut entries = 0;
    for (key, value) in extensions {
        validate_style_extension_key(key)?;
        validate_style_extension_value(value, 1, &mut entries)?;
    }
    if serde_json::to_vec(extensions)
        .map_err(|_| "扩展无法序列化为合法的 `JSON`".to_owned())?
        .len()
        > MAX_STYLE_EXTENSION_BYTES
    {
        return Err("每个样式扩展的紧凑 `JSON` 不能超过 16384 字节".into());
    }
    Ok(())
}

/// 校验空间样式目录，确保样式编号唯一且能作为对象编号使用。
pub fn validate_space_styles(
    styles: &[SpaceStyleSpec],
    default_style_id: Option<&str>,
) -> Result<(), String> {
    let mut ids = BTreeMap::new();
    for style in styles {
        validate_style_extensions(&style.extensions).map_err(|message| {
            format!("空间样式 `{}` 的 `extensions` 不合法：{message}", style.id)
        })?;
        if !is_object_id(&style.id) {
            return Err(format!("空间样式 `{}` 的编号不合法", style.id));
        }
        if style.name.trim().is_empty() {
            return Err(format!("空间样式 `{}` 的名称不能为空", style.id));
        }
        if style.visible_layers.as_ref().is_some_and(|layers| {
            layers
                .iter()
                .enumerate()
                .any(|(i, layer)| layers[..i].contains(layer))
        }) || style.filter_kinds.as_ref().is_some_and(|kinds| {
            kinds
                .iter()
                .enumerate()
                .any(|(i, kind)| kinds[..i].contains(kind))
        }) {
            return Err(format!("空间样式 `{}` 的图层或物件类别不能重复", style.id));
        }
        for (field, value, allowed) in [
            (
                "mode",
                style.mode.as_deref(),
                &["raw", "optimized", "extended"][..],
            ),
            (
                "rebuiltStyle",
                style.rebuilt_style.as_deref(),
                &["shapes", "blocks"][..],
            ),
            (
                "lighting",
                style.lighting.as_deref(),
                &["daylight", "warm", "night", "studio", "blueprint"][..],
            ),
        ] {
            if value.is_some_and(|value| !allowed.contains(&value)) {
                return Err(format!("空间样式 `{}` 的 `{field}` 不合法", style.id));
            }
        }
        if style
            .look
            .as_ref()
            .and_then(|look| look.opacity)
            .is_some_and(|opacity| !(0.0..=1.0).contains(&opacity))
        {
            return Err(format!(
                "空间样式 `{}` 的 `opacity` 必须在 0 到 1 之间",
                style.id
            ));
        }
        if ids.insert(style.id.as_str(), ()).is_some() {
            return Err(format!("空间样式编号重复：`{}`", style.id));
        }
    }
    if let Some(default_id) = default_style_id {
        if !is_object_id(default_id) {
            return Err(format!("默认空间样式编号不合法：`{default_id}`"));
        }
    }
    Ok(())
}

/// 空间文档（`spaces` 集合）。`regions`、`plots` 只是 head 的读缓存，历史在提交里。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    #[serde(rename = "_id")]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub owner: Owner,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_evidence: Option<OwnerEvidence>,
    pub visibility: Visibility,
    #[serde(default)]
    pub share_tokens: Vec<ShareTokenRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<Frame>,
    pub head: Head,
    #[serde(default)]
    pub regions: Vec<Region>,
    #[serde(default)]
    pub plots: Vec<Plot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub styles: Vec<SpaceStyleSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_style_id: Option<String>,
    #[serde(default)]
    pub composition_enabled: bool,
    /// 子空间引用与连接；与自身模型共用空间历史。
    #[serde(default)]
    pub members: Vec<UniverseMember>,
    #[serde(default)]
    pub links: Vec<UniverseLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_id: Option<String>,
    #[serde(default)]
    pub invitations: Vec<String>,
    pub storage_limit_bytes: u64,
    #[serde(default)]
    pub storage_used_bytes: u64,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

impl Space {
    /// 主人与证据的一致性（CMA `ResourcePolicyRecord::validate` 的规则）：
    /// 组织空间必须带同一组织的证据；个人空间不能带证据。
    ///
    /// 部署配置种子（`operator_seed`）只接受：组织主人、核验人是 [`OPERATOR_SEED_SUBJECT`]、
    /// 没有角色、证据里的组织编号就是主人（也就是部署配置里写的组织）。
    pub fn ownership_is_consistent(&self) -> bool {
        match (&self.owner.kind, &self.owner_evidence) {
            (OwnerKind::Person, None) => self.owner.is_valid(),
            (OwnerKind::Org, Some(evidence)) => {
                self.owner.is_valid()
                    && evidence.org_id == self.owner.id
                    && !evidence.issuer.trim().is_empty()
                    && match evidence.basis {
                        EvidenceBasis::OrgSubject => {
                            evidence.verified_by == evidence.org_id
                                && evidence.role_at_verification.is_none()
                        }
                        EvidenceBasis::OrgAdmin => {
                            is_subject_id(&evidence.verified_by)
                                && evidence.role_at_verification == Some(OrgRole::Admin)
                        }
                        EvidenceBasis::OperatorSeed => {
                            evidence.verified_by == OPERATOR_SEED_SUBJECT
                                && evidence.role_at_verification.is_none()
                        }
                    }
            }
            _ => false,
        }
    }
}

// ---------------------------------------------------------------------------
// 图层与变化记录（设计 4.2、4.4、5.2）
// ---------------------------------------------------------------------------

/// 图层。扫描层只有资源和对齐变换，没有区块和物件，所以这里只有两个值。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layer {
    /// 重建层：AI 按扫描轮廓重建，只由任务写入。
    Rebuilt,
    /// 扩展层：人和 AI 的修改，优先于重建层。
    Ext,
}

/// 区块变化；`hash = null` 表示删除这个区块。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct ChunkChange {
    pub layer: Layer,
    pub cx: i32,
    pub cy: i32,
    pub cz: i32,
    pub hash: Option<String>,
}

/// 物件或锚点的变化；`hash = null` 表示删除。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct IdChange {
    pub id: String,
    pub hash: Option<String>,
}

/// 由路径推断出的操作人类别（公开接口只返回这一项）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActorKind {
    /// 管理接口（建空间、定义区域等）。
    Admin,
    /// 实体区路径。
    Physical,
    /// 地块路径。
    Plot,
    /// 数据源路径。
    Source,
    /// 处理服务的任务（旧提交）和接口服务的后台任务。
    Job,
    /// 重建路径（重建包展开出的重建草稿，含部署种子），docs/design/server-slim.md 2.7。
    Rebuild,
}

/// 发布者（设计 5.2、9.5）。NyxID 在令牌里补上 agent key 编号后增加 `agentKeyId`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Actor {
    pub sub: String,
    pub nyx_service_id: String,
    pub scope: PathScope,
    pub kind: ActorKind,
}

/// 草稿创建者（与发布者不同时记录）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Author {
    pub sub: String,
}

/// 提交里的扫描信息。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanRef {
    pub asset_hash: String,
    #[serde(default)]
    pub web_model_hashes: Vec<String>,
    /// 4×4 列主序变换矩阵（扫描坐标 → 空间坐标）。
    pub transform: [f64; 16],
    /// 本地工具记下的对齐信息（任意 JSON 对象，规范化后 ≤ 4 KiB）：服务端原样保存、不解释，
    /// 只在 `/api/v1` 的快照里返回。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alignment: Option<Map<String, Value>>,
}

/// `scan.alignment` 规范化后的字节数上限。
pub const MAX_ALIGNMENT_BYTES: usize = 4 * 1024;

/// 对齐变换线性部分（左上 3×3）行列式的下限（不含）：不大于它就是退化或镜像。
/// 与本地工具 `processing/align.py` 的 `matrix_from_params`（`det > 1e-6`）相同。
pub const MIN_TRANSFORM_DET: f64 = 1e-6;
/// 对齐变换平移分量的绝对值上限（米，含），等于形状坐标的上限 [`crate::shape::MAX_COORD`]。
pub const MAX_TRANSFORM_TRANSLATION: f64 = crate::shape::MAX_COORD;
/// 线性部分各元素的绝对值上限（防止溢出）。
pub const MAX_TRANSFORM_ELEMENT: f64 = 1e7;

/// 扫描变换不合规。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("transform 必须是 16 个有限数（列主序 4×4），最后一行 [0,0,0,1]，线性部分可逆且不镜像（行列式 > 1e-6），平移的绝对值不超过 100000 米")]
pub struct TransformError;

/// 4×4 列主序仿射变换：16 个有限数（绝对值 ≤ [`MAX_TRANSFORM_ELEMENT`]），最后一行 [0,0,0,1]，
/// 线性部分可逆且不镜像（行列式 > [`MIN_TRANSFORM_DET`]），平移的绝对值 ≤ [`MAX_TRANSFORM_TRANSLATION`]。
pub fn check_transform(values: &[f64]) -> Result<[f64; 16], TransformError> {
    let matrix: [f64; 16] = values.try_into().map_err(|_| TransformError)?;
    if !matrix
        .iter()
        .all(|v| v.is_finite() && v.abs() <= MAX_TRANSFORM_ELEMENT)
    {
        return Err(TransformError);
    }
    if matrix[3] != 0.0 || matrix[7] != 0.0 || matrix[11] != 0.0 || matrix[15] != 1.0 {
        return Err(TransformError);
    }
    if matrix[12..15]
        .iter()
        .any(|t| t.abs() > MAX_TRANSFORM_TRANSLATION)
    {
        return Err(TransformError);
    }
    let m = |row: usize, col: usize| matrix[col * 4 + row];
    let det = m(0, 0) * (m(1, 1) * m(2, 2) - m(1, 2) * m(2, 1))
        - m(0, 1) * (m(1, 0) * m(2, 2) - m(1, 2) * m(2, 0))
        + m(0, 2) * (m(1, 0) * m(2, 1) - m(1, 1) * m(2, 0));
    // 不能镜像，也不能退化。
    if det <= MIN_TRANSFORM_DET {
        return Err(TransformError);
    }
    Ok(matrix)
}

/// `scan.alignment`：任意 JSON 对象，规范化后不超过 [`MAX_ALIGNMENT_BYTES`]。
pub fn check_alignment(alignment: &Map<String, Value>) -> Result<(), String> {
    let bytes = crate::canonical::canonical_json_of(alignment)
        .map_err(|error| format!("alignment 无法规范化：{error}"))?
        .len();
    if bytes > MAX_ALIGNMENT_BYTES {
        return Err(format!(
            "alignment 规范化后 {bytes} 字节，超过 {MAX_ALIGNMENT_BYTES}"
        ));
    }
    Ok(())
}

/// 提交（设计 5.2）。`at` 由服务端赋值 = max(当前时间, head.at)，随 seq 单调不减。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    #[serde(rename = "_id")]
    pub id: String,
    pub space_id: String,
    /// 空间主人的副本，写入时校验与空间一致（CMA lineage 规则）。
    pub owner: Owner,
    pub seq: u64,
    pub at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observed_at: Option<Timestamp>,
    pub actor: Actor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<Author>,
    pub message: String,
    /// 内联的操作（约 1MB 以内）；超出时存成资源，只放 `opsRef`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ops: Option<Vec<crate::ops::Op>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ops_ref: Option<String>,
    #[serde(default)]
    pub changed_chunks: Vec<ChunkChange>,
    #[serde(default)]
    pub changed_entities: Vec<IdChange>,
    #[serde(default)]
    pub changed_anchors: Vec<IdChange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regions_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scan: Option<ScanRef>,
    /// 每 50 次提交存一份完整状态清单的哈希。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyframe: Option<String>,
    /// 本次变更后的子空间完整状态；省略表示沿用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub composition: Option<UniverseState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_ref: Option<String>,
    /// 重建草稿发布的提交：重建包清单的资源哈希（提交的出处，不公开）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_ref: Option<String>,
}

/// 每隔多少次提交存一个关键帧。
pub const KEYFRAME_INTERVAL: u64 = 50;

/// 新提交的 `at`：max(当前时间, head.at)。调用方不能指定。
pub fn next_commit_at(now: Timestamp, head_at: Timestamp) -> Timestamp {
    now.max(head_at)
}

// ---------------------------------------------------------------------------
// 现实事件（设计 5.3、5.4）
// ---------------------------------------------------------------------------

/// 事件和锚点的可见级别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DataVisibility {
    Public,
    Internal,
}

/// 事件（`events` 集合）。更正也是一条事件，`corrects` 指向最初那条事件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    #[serde(rename = "_id")]
    pub id: String,
    pub space_id: String,
    pub owner: Owner,
    /// 现实发生时间（可以晚到）。
    pub at: Timestamp,
    /// 服务端记录时间。
    pub recorded_at: Timestamp,
    /// 来自路径 `/sources/{source}`，请求体里不能另填。
    pub source: String,
    pub source_event_id: String,
    /// 撤回时为空。
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub event_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visibility: Option<DataVisibility>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrects: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retracted: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub redacted: bool,
    /// 写入者（设计 9.5）：调用者 sub、服务编号、路径范围 `source:<名称>`。公开接口不返回。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<Actor>,
}

/// 事件编号：由 `(spaceId, source, sourceEventId)` 确定，同一条事件重试时编号不变。
/// `ev_` + `sha256(spaceId ‖ 0x00 ‖ source ‖ 0x00 ‖ sourceEventId)` 的前 32 位十六进制。
pub fn event_id(space_id: &str, source: &str, source_event_id: &str) -> String {
    let digest = crate::sha256_hex(format!("{space_id}\0{source}\0{source_event_id}").as_bytes());
    format!("ev_{}", &digest[..32])
}

/// 状态类事件的定期快照（`stateSnapshots` 集合，设计 5.5）：某时刻各 (锚点, 状态 key) 的
/// **公开**状态（只由公开事件算出，值已按公开字段投影）。
///
/// `computedAt` 之后记录的、`at ≤ 快照时刻` 的事件（晚到事件、更正）会让快照失效，
/// 读取时检查；抹除事件内容时删除受影响的快照。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateSnapshot {
    #[serde(rename = "_id")]
    pub id: String,
    pub space_id: String,
    pub owner: Owner,
    /// 快照时刻：包含全部 `at ≤ 这个时刻` 的事件。
    pub at: Timestamp,
    /// 计算时考虑到的最晚记录时间。
    pub computed_at: Timestamp,
    #[serde(default)]
    pub states: Vec<SnapshotState>,
}

/// 快照里的一项状态。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotState {
    pub anchor_id: String,
    pub key: String,
    pub value: Value,
    /// 决定这个状态的事件的 `at`。
    pub since: Timestamp,
    pub event_id: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub type_version: u32,
    /// 决定这个状态的事件的公开字段（按 publicFields 投影；被抹除时为空），网站的标签模板用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

/// 状态类事件的规则：从此刻起该锚点处于某状态，直到同一 key 的下一条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateRule {
    pub key: String,
    /// 状态值取自事件 `data` 的哪个字段（点分路径）；不填就用事件类型名。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// 这类事件表示状态结束（例如"离座"）。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub clears: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DisplayKind {
    Highlight,
    Icon,
    Label,
    Path,
    SpawnEntity,
    Heat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PathRole {
    Origin,
    Destination,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatSpec {
    pub window_sec: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<f64>,
}

/// 显示规则：网站只实现这几种显示方式。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Display {
    pub kind: DisplayKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<[u8; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<u32>,
    /// 只能引用公开字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label_template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entity_asset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_role: Option<PathRole>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heat: Option<HeatSpec>,
}

/// 事件类型（`eventTypes` 集合），只追加的版本记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventType {
    pub space_id: String,
    #[serde(rename = "type")]
    pub name: String,
    pub version: u32,
    /// JSON Schema。
    pub schema: Value,
    /// 公开接口只返回这些字段（点分路径）。
    #[serde(default)]
    pub public_fields: Vec<String>,
    pub default_visibility: DataVisibility,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<StateRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_age_sec: Option<u32>,
    pub display: Display,
}

// ---------------------------------------------------------------------------
// 草稿（设计 5.6）
// ---------------------------------------------------------------------------

/// 草稿碰过的键，发布时和 (baseSeq, head] 的变化求交集判断冲突。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Touched {
    #[serde(default)]
    pub chunks: Vec<crate::chunk::ChunkKey>,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub anchors: Vec<String>,
    #[serde(default)]
    pub regions: bool,
    #[serde(default)]
    pub plots: bool,
    #[serde(default)]
    pub palette: bool,
    /// 草稿有 `setScan`（只在重建草稿里）。旧文档没有这一项，为 false 时也不写。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub scan: bool,
    /// 草稿有 `clearRebuilt`，或者重建草稿改过重建层（只在重建草稿里）。为 false 时不写。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rebuilt_layer: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftChunk {
    pub layer: Layer,
    pub cx: i32,
    pub cy: i32,
    pub cz: i32,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    #[serde(rename = "_id")]
    pub id: String,
    pub space_id: String,
    pub owner: Owner,
    pub scope: PathScope,
    pub base_seq: u64,
    pub rev: u64,
    pub created_by: Author,
    #[serde(default)]
    pub ops: Vec<crate::ops::Op>,
    #[serde(default)]
    pub touched: Touched,
    #[serde(default)]
    pub result_chunks: Vec<DraftChunk>,
    /// 30 天过期。
    pub expires_at: Timestamp,
}

/// 草稿保留时间。
pub const DRAFT_TTL_SECONDS: i64 = 30 * 24 * 3600;

// ---------------------------------------------------------------------------
// 组合宇宙（设计 4.5）
// ---------------------------------------------------------------------------

/// 成员空间绕 y 轴的旋转，只能是 0/90/180/270。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub enum Rotation {
    R0,
    R90,
    R180,
    R270,
}

impl TryFrom<u16> for Rotation {
    type Error = String;
    fn try_from(value: u16) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Rotation::R0),
            90 => Ok(Rotation::R90),
            180 => Ok(Rotation::R180),
            270 => Ok(Rotation::R270),
            other => Err(format!("旋转只能是 0、90、180、270，收到 {other}")),
        }
    }
}

impl From<Rotation> for u16 {
    fn from(value: Rotation) -> Self {
        match value {
            Rotation::R0 => 0,
            Rotation::R90 => 90,
            Rotation::R180 => 180,
            Rotation::R270 => 270,
        }
    }
}

impl Rotation {
    /// 先绕成员空间原点旋转，再平移 `offset`（格）。
    pub fn place(self, cell: [i64; 3], offset: [i64; 3]) -> [i64; 3] {
        let [x, y, z] = cell;
        // 与形状变换的偏航方向一致：x' = x cos + z sin，z' = −x sin + z cos。
        let (x, z) = match self {
            Rotation::R0 => (x, z),
            Rotation::R90 => (z, -x),
            Rotation::R180 => (-x, -z),
            Rotation::R270 => (-z, x),
        };
        [x + offset[0], y + offset[1], z + offset[2]]
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UniverseMember {
    pub space_id: String,
    pub offset: [i64; 3],
    pub rotation: Rotation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnchorRef {
    pub space_id: String,
    pub anchor_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkKind {
    Door,
    Portal,
    Street,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UniverseLink {
    pub from: AnchorRef,
    pub to: AnchorRef,
    pub kind: LinkKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UniverseState {
    #[serde(default)]
    pub members: Vec<UniverseMember>,
    #[serde(default)]
    pub links: Vec<UniverseLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UniverseHead {
    pub seq: u64,
    pub at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Universe {
    #[serde(rename = "_id")]
    pub id: String,
    pub name: String,
    pub owner: Owner,
    pub visibility: Visibility,
    #[serde(default)]
    pub share_tokens: Vec<ShareTokenRecord>,
    pub head: UniverseHead,
    #[serde(default)]
    pub members: Vec<UniverseMember>,
    #[serde(default)]
    pub links: Vec<UniverseLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_id: Option<String>,
    pub created_at: Timestamp,
    /// 组织主人的归属证据（规则与空间相同，设计 9.2）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_evidence: Option<OwnerEvidence>,
    /// 组合主人邀请加入的空间：被邀请空间的主人调用加入接口时不需要组合的管理权限。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub invitations: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<Timestamp>,
}

/// 每次修订都存完整的新状态。`_id` = `<组合编号>:<seq>`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UniverseRevision {
    pub universe_id: String,
    pub seq: u64,
    pub at: Timestamp,
    pub actor: Actor,
    pub message: String,
    pub state: UniverseState,
    /// 组合主人的副本（子集合冗余主人字段，设计 9.4）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<Owner>,
}

// ---------------------------------------------------------------------------
// 任务（设计 6.4）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Running,
    Done,
    Failed,
}

/// 任务种类。`scan_import`、`align`、`rebuild`、`voxelize`、`web_model`、`model_import` 是处理服务
/// 下线前的种类，不再新建，只留着读旧记录（docs/design/server-slim.md 2.1）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobKind {
    UploadVerify,
    ScanImport,
    Align,
    Rebuild,
    Voxelize,
    WebModel,
    ModelImport,
    OpsFromUpload,
    /// 部署种子导入重建包（docs/design/server-slim.md 第 7 节）。
    BundleImport,
}

impl JobKind {
    /// 已下线的种类：不再新建，清理时把还在排队或运行的标记失败。
    pub fn is_retired(self) -> bool {
        matches!(
            self,
            JobKind::ScanImport
                | JobKind::Align
                | JobKind::Rebuild
                | JobKind::Voxelize
                | JobKind::WebModel
                | JobKind::ModelImport
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    #[serde(rename = "_id")]
    pub id: String,
    pub space_id: String,
    pub owner: Owner,
    pub kind: JobKind,
    #[serde(default)]
    pub params: Value,
    pub status: JobStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease_owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease_until: Option<Timestamp>,
    pub attempt: u32,
    pub max_attempts: u32,
    /// 上一次的错误：处理服务写的是一段文字，接口服务的后台执行器写 `{class, message, at}`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<JobError>,
    /// 退回队列后最早什么时候再领取（按退避计算，docs/design/server-slim.md 4.2）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_before: Option<Timestamp>,
    /// 以前的错误（重新排队时把上一次的错误追加进来，最多留 [`JOB_HISTORY_MAX`] 条）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<JobError>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_commit_id: Option<String>,
    pub created_at: Timestamp,
    /// 发起者（处理服务写提交时用作提交的 sub 和服务编号）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<RequestActor>,
    /// 发起任务的路径范围（`physical` 或 `plot:<编号>`），经地块路径只能查到本地块的任务。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<PathScope>,
    /// 任务的非提交结果（任意 JSON），例如 `{needsAlignment, proposedTransform, errorCm}`、`{modelHash}`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    /// 运行中的进度（任意 JSON，由执行任务的一方写入），例如 `ops_from_upload` 的
    /// `{opsApplied, opsTotal}`。接口原样返回（设计 6.4：任务进度可以经接口查询）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<Value>,
    /// 处理服务领取时写入。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<Timestamp>,
    /// 完成或最终失败时写入。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<Timestamp>,
}

/// 任务失败的类别（docs/design/server-slim.md 4.2）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ErrorClass {
    /// 内容不合规、哈希或大小不符、参数不对、主机不在列表：不重试，直接失败。
    Content,
    /// 下载失败（403、404、408、429、5xx、网络错误、超时）：按退避重试。
    Fetch,
    /// 数据库抖动、草稿在处理期间被别人改了：按退避重试。
    Transient,
}

impl ErrorClass {
    pub fn name(self) -> &'static str {
        match self {
            ErrorClass::Content => "content",
            ErrorClass::Fetch => "fetch",
            ErrorClass::Transient => "transient",
        }
    }
}

/// 任务的一次错误。处理服务下线前写的是一段文字；接口服务的后台执行器写带类别和时间的对象。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum JobError {
    Detail {
        class: ErrorClass,
        message: String,
        at: Timestamp,
    },
    Text(String),
}

impl JobError {
    pub fn message(&self) -> &str {
        match self {
            JobError::Detail { message, .. } => message,
            JobError::Text(text) => text,
        }
    }

    /// 类别；旧记录（一段文字）没有类别。
    pub fn class(&self) -> Option<ErrorClass> {
        match self {
            JobError::Detail { class, .. } => Some(*class),
            JobError::Text(_) => None,
        }
    }
}

/// `history` 最多留几条。
pub const JOB_HISTORY_MAX: usize = 10;

/// 发起请求的调用者（任务、上传会话记录这一项）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestActor {
    pub sub: String,
    pub nyx_service_id: String,
}

/// 默认重试次数。
pub const JOB_MAX_ATTEMPTS: u32 = 3;

impl JobKind {
    /// 这一种任务最多试几次（docs/design/server-slim.md 4.2）：`upload_verify` 3 次；
    /// `ops_from_upload` 2 次（重任务反复失败多半是资源问题，少试）；`bundle_import` 5 次
    /// （下载类失败要多给机会）；已下线的种类沿用默认的 3 次。
    pub fn max_attempts(self) -> u32 {
        match self {
            JobKind::OpsFromUpload => 2,
            JobKind::BundleImport => 5,
            _ => JOB_MAX_ATTEMPTS,
        }
    }

    /// 存储里的名称。
    pub fn name(self) -> &'static str {
        match self {
            JobKind::UploadVerify => "upload_verify",
            JobKind::ScanImport => "scan_import",
            JobKind::Align => "align",
            JobKind::Rebuild => "rebuild",
            JobKind::Voxelize => "voxelize",
            JobKind::WebModel => "web_model",
            JobKind::ModelImport => "model_import",
            JobKind::OpsFromUpload => "ops_from_upload",
            JobKind::BundleImport => "bundle_import",
        }
    }

    /// 已下线的种类（清理第 0 步把还在排队或运行的标记失败）。
    pub const RETIRED: [JobKind; 6] = [
        JobKind::ScanImport,
        JobKind::Align,
        JobKind::Rebuild,
        JobKind::Voxelize,
        JobKind::WebModel,
        JobKind::ModelImport,
    ];
}
/// 任务租约时长。
pub const JOB_LEASE_SECONDS: i64 = 180;

// ---------------------------------------------------------------------------
// 上传会话（设计 6.1）
// ---------------------------------------------------------------------------

/// 上传会话的状态（与处理服务 `store.py` 的 `UploadStatus` 相同）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UploadStatus {
    /// 接收分片中。
    Open,
    /// 调用方已"完成上传"，`upload_verify` 任务排队中。
    Complete,
    /// 校验通过，已登记成资源（`assetHash`）；哈希已存在时创建即为此状态（`reused`）。
    Done,
    /// 校验失败，分片已删除。
    Failed,
    /// 超过 24 小时没完成，清理中。
    Expired,
}

/// 上传时声明的文件格式（`declaredFormat`）。接口服务在收到第 0 片时按它核对文件头；
/// 处理服务校验时再嗅探一遍，把实际格式写进 `format`（`glb | draco | obj | zip | png | jpeg |
/// webp | ndjson | ndjson+gzip | text`）和 `contentType`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UploadFormat {
    Glb,
    /// Draco 网格（也接受名称 `draco`）。
    Drc,
    Obj,
    /// zip：里面一个 glb / drc / obj + 贴图（例如 Scaniverse 导出）。
    Zip,
    Png,
    Jpeg,
    Webp,
    /// 每行一个 JSON 对象（ops 用途）。
    Ndjson,
    /// gzip 压缩的 NDJSON（ops 用途）。
    Gzip,
    /// UTF-8 纯文本（script 用途）。
    Text,
    /// UTF-8 JSON 对象（authored 用途：AI 物件集）。
    Json,
}

impl UploadFormat {
    pub const ALL: [UploadFormat; 11] = [
        UploadFormat::Glb,
        UploadFormat::Drc,
        UploadFormat::Obj,
        UploadFormat::Zip,
        UploadFormat::Png,
        UploadFormat::Jpeg,
        UploadFormat::Webp,
        UploadFormat::Ndjson,
        UploadFormat::Gzip,
        UploadFormat::Text,
        UploadFormat::Json,
    ];

    pub fn name(self) -> &'static str {
        match self {
            UploadFormat::Glb => "glb",
            UploadFormat::Drc => "drc",
            UploadFormat::Obj => "obj",
            UploadFormat::Zip => "zip",
            UploadFormat::Png => "png",
            UploadFormat::Jpeg => "jpeg",
            UploadFormat::Webp => "webp",
            UploadFormat::Ndjson => "ndjson",
            UploadFormat::Gzip => "gzip",
            UploadFormat::Text => "text",
            UploadFormat::Json => "json",
        }
    }

    /// 按名称找格式；也接受处理服务的叫法 `draco`、`ndjson+gzip`。
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "draco" => Some(UploadFormat::Drc),
            "ndjson+gzip" => Some(UploadFormat::Gzip),
            _ => Self::ALL.into_iter().find(|format| format.name() == name),
        }
    }

    /// 这种格式的 Content-Type（与处理服务 `processing/sniff.py` 的 `CONTENT_TYPES` 相同）。
    pub fn content_type(self) -> &'static str {
        match self {
            UploadFormat::Glb => "model/gltf-binary",
            UploadFormat::Drc => "application/x-draco",
            UploadFormat::Obj => "model/obj",
            UploadFormat::Zip => "application/zip",
            UploadFormat::Png => "image/png",
            UploadFormat::Jpeg => "image/jpeg",
            UploadFormat::Webp => "image/webp",
            UploadFormat::Ndjson => "application/x-ndjson",
            UploadFormat::Gzip => "application/gzip",
            UploadFormat::Text => "text/plain; charset=utf-8",
            UploadFormat::Json => "application/json",
        }
    }
}

/// 已收到的一片。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UploadPart {
    pub size: u64,
    pub sha256: String,
}

/// 上传会话（`uploads` 集合）。`_id` 同时是 GridFS 数据块的 `files_id`；
/// 第 n 片（从 0 开始）切成 256KiB 的数据块，序号 = `n × (partSize / 256KiB) + i`。
///
/// 处理服务（`handlers/upload_verify.py`）读 `{_id, spaceId, owner, purpose, size, sha256, status}`，
/// 只处理 `status: complete` 的上传，回写 `status: done|failed`、`assetHash`、`format`、
/// `contentType`、`verifiedAt`、`verifiedSha256`、`error`、`failedAt`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upload {
    #[serde(rename = "_id")]
    pub id: String,
    pub space_id: String,
    pub owner: Owner,
    /// 创建时的路径范围：`physical` 或 `plot:<编号>`；之后的分片、完成、查询必须走同一路径。
    pub scope: PathScope,
    pub purpose: crate::scope::UploadPurpose,
    /// 调用方声明的格式。
    pub declared_format: UploadFormat,
    pub status: UploadStatus,
    /// 调用方声明的总字节数。
    pub size: u64,
    /// 调用方声明的整体 SHA-256（小写十六进制）。
    pub sha256: String,
    pub part_size: u64,
    pub part_count: u64,
    /// 已收到的分片，键是片号的十进制字符串。
    #[serde(default)]
    pub parts: BTreeMap<String, UploadPart>,
    /// 第 0 片的文件头已核对通过。
    #[serde(default)]
    pub header_checked: bool,
    pub actor: RequestActor,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<Timestamp>,
    /// "完成上传"时创建的 `upload_verify` 任务。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    /// 创建时哈希已存在，直接复用了已有资源，没有接收数据。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reused: bool,
    // ---- 以下由处理服务写入（复用时由接口服务写 assetHash） ----
    /// 校验通过后的资源哈希（等于 `sha256`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_hash: Option<String>,
    /// 处理服务嗅探出的实际格式。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_at: Option<Timestamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_sha256: Option<String>,
    /// 校验失败的原因。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed_at: Option<Timestamp>,
}

/// GridFS 数据块大小，固定 256KiB（与处理服务 `assets.py` 的 `ASSET_CHUNK_SIZE` 相同）。
pub const ASSET_CHUNK_SIZE: u64 = 256 * 1024;
/// 分片大小上限。
pub const MAX_UPLOAD_PART_SIZE: u64 = 32 * 1024 * 1024;
/// 没完成的上传保留时间（处理服务按 `createdAt` 清理）。
pub const UPLOAD_TTL_SECONDS: i64 = 24 * 3600;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ts(ms: i64) -> Timestamp {
        Timestamp::from_millis(ms).unwrap()
    }

    fn space(owner: Owner, evidence: Option<OwnerEvidence>) -> Space {
        Space {
            id: "front-hall".into(),
            name: "前厅".into(),
            description: String::new(),
            owner,
            owner_evidence: evidence,
            visibility: Visibility::Unlisted,
            share_tokens: vec![],
            frame: None,
            head: Head {
                seq: 0,
                at: ts(0),
                commit_id: None,
            },
            regions: vec![],
            plots: vec![],
            styles: vec![],
            default_style_id: None,
            composition_enabled: false,
            members: Vec::new(),
            links: Vec::new(),
            theme_id: None,
            invitations: Vec::new(),
            storage_limit_bytes: 1 << 30,
            storage_used_bytes: 0,
            created_at: ts(0),
            updated_at: ts(0),
        }
    }

    #[test]
    fn ownership_consistency_follows_cma_lineage_rules() {
        assert!(space(Owner::person("alice"), None).ownership_is_consistent());
        let evidence = OwnerEvidence {
            issuer: "https://nyx.example".into(),
            org_id: "org-1".into(),
            verified_by: "alice".into(),
            verified_at: ts(1),
            basis: EvidenceBasis::OrgAdmin,
            role_at_verification: Some(OrgRole::Admin),
        };
        assert!(space(Owner::org("org-1"), Some(evidence.clone())).ownership_is_consistent());
        assert!(!space(Owner::org("org-1"), None).ownership_is_consistent());
        assert!(!space(Owner::org("org-2"), Some(evidence.clone())).ownership_is_consistent());
        assert!(!space(Owner::person("alice"), Some(evidence.clone())).ownership_is_consistent());
        let mut member = evidence.clone();
        member.role_at_verification = Some(OrgRole::Member);
        assert!(!space(Owner::org("org-1"), Some(member)).ownership_is_consistent());
        let subject = OwnerEvidence {
            verified_by: "org-1".into(),
            basis: EvidenceBasis::OrgSubject,
            role_at_verification: None,
            ..evidence
        };
        assert!(space(Owner::org("org-1"), Some(subject.clone())).ownership_is_consistent());
        let mut spoofed = subject.clone();
        spoofed.verified_by = "org-2".into();
        assert!(!space(Owner::org("org-1"), Some(spoofed)).ownership_is_consistent());
    }

    #[test]
    fn operator_seed_evidence_only_for_the_configured_org() {
        let seed = OwnerEvidence {
            issuer: "https://nyx.example".into(),
            org_id: "org-1".into(),
            verified_by: OPERATOR_SEED_SUBJECT.into(),
            verified_at: ts(1),
            basis: EvidenceBasis::OperatorSeed,
            role_at_verification: None,
        };
        assert!(space(Owner::org("org-1"), Some(seed.clone())).ownership_is_consistent());
        // 证据里的组织必须就是主人（部署配置里的组织）。
        assert!(!space(Owner::org("org-2"), Some(seed.clone())).ownership_is_consistent());
        // 只给组织主人。
        assert!(!space(Owner::person("org-1"), Some(seed.clone())).ownership_is_consistent());
        // 核验人只能是固定的种子身份，不能冒用真实调用者，也不能带角色。
        let mut by_person = seed.clone();
        by_person.verified_by = "alice".into();
        assert!(!space(Owner::org("org-1"), Some(by_person)).ownership_is_consistent());
        let mut with_role = seed.clone();
        with_role.role_at_verification = Some(OrgRole::Admin);
        assert!(!space(Owner::org("org-1"), Some(with_role)).ownership_is_consistent());
        let mut no_issuer = seed.clone();
        no_issuer.issuer = " ".into();
        assert!(!space(Owner::org("org-1"), Some(no_issuer)).ownership_is_consistent());
        // 别的依据不能借用种子身份。
        let mut admin_basis = seed.clone();
        admin_basis.basis = EvidenceBasis::OrgAdmin;
        admin_basis.role_at_verification = Some(OrgRole::Admin);
        assert!(!space(Owner::org("org-1"), Some(admin_basis)).ownership_is_consistent());
        // 存储形式。
        let value = serde_json::to_value(&seed).unwrap();
        assert_eq!(value["basis"], "operator_seed");
        assert_eq!(value["verifiedBy"], "system:demo-seed");
        assert!(value.get("roleAtVerification").is_none());
    }

    #[test]
    fn space_document_shape() {
        let value = serde_json::to_value(space(Owner::person("alice"), None)).unwrap();
        assert_eq!(value["_id"], "front-hall");
        assert_eq!(value["owner"], json!({"kind":"person","id":"alice"}));
        assert_eq!(
            value["head"],
            json!({"seq":0,"at":"1970-01-01T00:00:00.000Z"})
        );
        assert_eq!(value["visibility"], "unlisted");
        let back: Space = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(back.owner, Owner::person("alice"));
        // 新版本副本写入的字段，旧版本副本也能读（先扩后收）。
        let mut newer = value;
        newer["fieldFromNewerRelease"] = json!({"x": 1});
        newer["head"]["extra"] = json!(true);
        assert!(serde_json::from_value::<Space>(newer).is_ok());
    }

    #[test]
    fn layout_rules() {
        let region = |id: &str, kind, b: [i64; 6]| Region {
            id: id.into(),
            kind,
            boxes: vec![GridBox::from_array(b).unwrap()],
            name: None,
        };
        let regions = vec![
            region("hall", RegionKind::Physical, [0, 0, 0, 100, 60, 100]),
            region("garden", RegionKind::Virtual, [100, 0, 0, 200, 60, 100]),
        ];
        let plot = |id: &str, region_id: &str, b: [i64; 6]| Plot {
            id: id.into(),
            region_id: region_id.into(),
            boxes: vec![GridBox::from_array(b).unwrap()],
            name: None,
        };
        assert!(
            validate_layout(&regions, &[plot("p1", "garden", [100, 0, 0, 120, 20, 20])]).is_ok()
        );
        assert!(validate_layout(&regions, &[plot("p1", "hall", [0, 0, 0, 20, 20, 20])]).is_err());
        assert!(
            validate_layout(&regions, &[plot("p1", "garden", [90, 0, 0, 120, 20, 20])]).is_err()
        );
        assert!(
            validate_layout(&regions, &[plot("p1", "nope", [100, 0, 0, 120, 20, 20])]).is_err()
        );
    }

    #[test]
    fn rotation_places_cells() {
        assert_eq!(Rotation::R90.place([1, 2, 0], [10, 0, 0]), [10, 2, -1]);
        assert_eq!(Rotation::R180.place([1, 2, 3], [0, 0, 0]), [-1, 2, -3]);
        assert_eq!(serde_json::to_value(Rotation::R270).unwrap(), json!(270));
        assert!(serde_json::from_value::<Rotation>(json!(45)).is_err());
    }

    #[test]
    fn commit_at_is_monotonic() {
        assert_eq!(next_commit_at(ts(5), ts(10)), ts(10));
        assert_eq!(next_commit_at(ts(15), ts(10)), ts(15));
    }

    #[test]
    fn transforms_must_be_affine_and_invertible() {
        let identity = [
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 2.0, 0.0, 3.0, 1.0,
        ];
        assert_eq!(check_transform(&identity), Ok(identity));
        assert!(check_transform(&identity[..15]).is_err());
        let mut projective = identity;
        projective[3] = 0.5;
        assert!(check_transform(&projective).is_err());
        let mut flat = identity;
        flat[0] = 0.0;
        assert!(check_transform(&flat).is_err());
        let mut mirrored = identity;
        mirrored[0] = -1.0;
        assert!(check_transform(&mirrored).is_err());
        let mut nan = identity;
        nan[12] = f64::NAN;
        assert!(check_transform(&nan).is_err());
        let mut huge = identity;
        huge[0] = 2e7;
        assert!(check_transform(&huge).is_err());
    }

    /// 边界值与本地工具 `matrix_from_params` 相同：行列式必须 > 1e-6，平移绝对值 ≤ 1e5。
    #[test]
    fn transform_limits_match_the_local_tool() {
        let scaled = |s: f64| {
            [
                s, 0.0, 0.0, 0.0, 0.0, s, 0.0, 0.0, 0.0, 0.0, s, 0.0, 0.0, 0.0, 0.0, 1.0,
            ]
        };
        // 毫米 → 米（0.001 倍，行列式 1e-9）：拒绝。
        assert!(check_transform(&scaled(0.001)).is_err());
        // 0.0099³ ≈ 9.7e-7：不大于下限，拒绝；0.011³ ≈ 1.33e-6：通过。
        assert!(check_transform(&scaled(0.0099)).is_err());
        assert!(check_transform(&scaled(0.011)).is_ok());
        let translated = |x: f64, y: f64, z: f64| {
            let mut m = scaled(1.0);
            m[12] = x;
            m[13] = y;
            m[14] = z;
            m
        };
        assert!(check_transform(&translated(1e5, -1e5, 0.0)).is_ok());
        assert!(check_transform(&translated(1e5 + 1.0, 0.0, 0.0)).is_err());
        assert!(check_transform(&translated(0.0, -100_000.5, 0.0)).is_err());
        assert!(check_transform(&translated(0.0, 0.0, 2e6)).is_err());
        assert_eq!(MAX_TRANSFORM_TRANSLATION, 1e5);
        assert_eq!(MIN_TRANSFORM_DET, 1e-6);
    }

    #[test]
    fn alignment_is_a_small_object() {
        let small = json!({"method": "auto", "rotationDeg": -61.42, "errorCm": 0.8});
        assert!(check_alignment(small.as_object().unwrap()).is_ok());
        // 规范化后正好 4096 字节可以，多一个字节不行。
        let exact = |n: usize| json!({"n": "x".repeat(n)});
        let overhead = r#"{"n":""}"#.len();
        assert!(
            check_alignment(exact(MAX_ALIGNMENT_BYTES - overhead).as_object().unwrap()).is_ok()
        );
        assert!(check_alignment(
            exact(MAX_ALIGNMENT_BYTES - overhead + 1)
                .as_object()
                .unwrap()
        )
        .is_err());
    }

    #[test]
    fn new_enum_values_and_retired_job_kinds() {
        assert_eq!(serde_json::to_value(ActorKind::Rebuild).unwrap(), "rebuild");
        assert_eq!(
            serde_json::to_value(JobKind::BundleImport).unwrap(),
            "bundle_import"
        );
        for kind in [
            JobKind::ScanImport,
            JobKind::Align,
            JobKind::Rebuild,
            JobKind::Voxelize,
            JobKind::WebModel,
            JobKind::ModelImport,
        ] {
            assert!(kind.is_retired(), "{kind:?}");
        }
        for kind in [
            JobKind::UploadVerify,
            JobKind::OpsFromUpload,
            JobKind::BundleImport,
        ] {
            assert!(!kind.is_retired(), "{kind:?}");
        }
        // 草稿碰过的键：新的两项为 false 时不写，旧文档原样往返。
        let old = json!({"chunks": [], "entities": ["a"], "anchors": [], "regions": false,
            "plots": false, "palette": false});
        let touched: Touched = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(&touched).unwrap(), old);
        let rebuilt = Touched {
            scan: true,
            rebuilt_layer: true,
            ..touched
        };
        let value = serde_json::to_value(&rebuilt).unwrap();
        assert_eq!(value["scan"], true);
        assert_eq!(value["rebuiltLayer"], true);
    }

    #[test]
    fn 空间样式拒绝不支持的渲染选项() {
        let valid = json!({"id": "custom-room", "name": "自定义房间", "mode": "raw",
            "rebuiltStyle": "blocks", "lighting": "studio", "look": {"opacity": 0.5, "edgeColor": "#fff"}});
        let style = |value| serde_json::from_value::<SpaceStyleSpec>(value).unwrap();
        assert!(validate_space_styles(&[style(valid.clone())], None).is_ok());
        for (field, value) in [
            ("mode", "invalid"),
            ("rebuiltStyle", "invalid"),
            ("lighting", "invalid"),
        ] {
            let mut invalid = valid.clone();
            invalid[field] = json!(value);
            assert!(
                validate_space_styles(&[style(invalid)], None).is_err(),
                "{field}"
            );
        }
        for opacity in [-0.1, 1.1] {
            let mut invalid = valid.clone();
            invalid["look"]["opacity"] = json!(opacity);
            assert!(validate_space_styles(&[style(invalid)], None).is_err());
        }
        for opacity in [0.0, 1.0] {
            let mut boundary = valid.clone();
            boundary["look"]["opacity"] = json!(opacity);
            assert!(validate_space_styles(&[style(boundary)], None).is_ok());
        }
    }

    #[test]
    fn 命名样式图层和类别往返并拒绝非法或重复标识() {
        let old = json!({"id": "custom-room", "name": "自定义房间"});
        let decoded: SpaceStyleSpec = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(decoded).unwrap(), old);
        for layers in [
            json!([]),
            json!(["ext"]),
            json!(["rebuilt"]),
            json!(["scan", "rebuilt", "ext"]),
        ] {
            let mut value = old.clone();
            value["visibleLayers"] = layers;
            value["filterKinds"] = json!(["structure", "object"]);
            let style: SpaceStyleSpec = serde_json::from_value(value.clone()).unwrap();
            assert!(validate_space_styles(std::slice::from_ref(&style), None).is_ok());
            assert_eq!(serde_json::to_value(style).unwrap(), value);
        }
        for (field, invalid) in [
            ("visibleLayers", json!([""])),
            ("visibleLayers", json!(["unknown"])),
            ("visibleLayers", json!(["ext", "ext"])),
            ("filterKinds", json!([""])),
            ("filterKinds", json!(["template"])),
            ("filterKinds", json!(["object", "object"])),
        ] {
            let mut value = old.clone();
            value[field] = invalid;
            if let Ok(style) = serde_json::from_value::<SpaceStyleSpec>(value) {
                assert!(validate_space_styles(&[style], None).is_err());
            }
        }
    }

    #[test]
    fn 样式扩展无损往返且缺省与空对象不增加字段() {
        let old = json!({"id": "custom-room", "name": "自定义房间"});
        for value in [
            old.clone(),
            json!({"id": "custom-room", "name": "自定义房间", "extensions": {}}),
        ] {
            let style: SpaceStyleSpec = serde_json::from_value(value).unwrap();
            assert!(validate_space_styles(std::slice::from_ref(&style), None).is_ok());
            assert_eq!(serde_json::to_value(style).unwrap(), old);
        }
        let mut value = old;
        value["extensions"] =
            json!({"策展": {"标题": "共创展", "配置": [true, null, -0.25, {"版本": 2}]}});
        let style: SpaceStyleSpec = serde_json::from_value(value.clone()).unwrap();
        assert!(validate_space_styles(std::slice::from_ref(&style), None).is_ok());
        assert_eq!(serde_json::to_value(style).unwrap(), value);
    }

    #[test]
    fn 样式扩展递归拒绝不安全键名与越界整数() {
        let valid = |extensions: Value| {
            let style: SpaceStyleSpec = serde_json::from_value(json!({
                "id": "custom-room", "name": "自定义房间", "extensions": extensions
            }))
            .unwrap();
            validate_space_styles(&[style], None).is_ok()
        };
        for key in [
            "",
            "$date",
            "a$b",
            "a.b",
            "a\0b",
            "a\nb",
            "__proto__",
            "constructor",
            "prototype",
            &"键".repeat(43),
        ] {
            for extensions in [json!({key: 1}), json!({"配置": [{key: 1}]})] {
                assert!(!valid(extensions), "键名应被拒绝：{key:?}");
            }
        }
        for number in [
            json!(u64::MAX),
            json!(i64::MIN),
            json!(9_007_199_254_740_992_i64),
            json!(1e100),
        ] {
            assert!(!valid(json!({"数值": number})));
        }
        assert!(valid(
            json!({"安全边界": [9_007_199_254_740_991_i64, -9_007_199_254_740_991_i64], "小数": 0.125, "键".repeat(42): true})
        ));
    }

    #[test]
    fn 样式扩展按整体条目深度和编码字节数校验边界() {
        let valid = |extensions: Value| {
            let style: SpaceStyleSpec = serde_json::from_value(json!({
                "id": "custom-room", "name": "自定义房间", "extensions": extensions
            }))
            .unwrap();
            validate_space_styles(&[style], None).is_ok()
        };
        for (count, expected) in [(256, true), (257, false)] {
            let object: Map<String, Value> = (0..count)
                .map(|i| (format!("键{i}"), json!(true)))
                .collect();
            assert_eq!(valid(Value::Object(object)), expected);
            assert_eq!(
                valid(json!({"数组": vec![Value::Null; count - 1]})),
                expected
            );
        }
        for (depth, expected) in [(8, true), (9, false)] {
            let nested = (0..depth - 1).fold(Value::Null, |value, _| json!([value]));
            assert_eq!(valid(json!({"层": nested})), expected);
        }
        let overhead = serde_json::to_vec(&json!({"内容": ""})).unwrap().len();
        assert!(valid(
            json!({"内容": "x".repeat(MAX_STYLE_EXTENSION_BYTES - overhead)})
        ));
        assert!(!valid(
            json!({"内容": "x".repeat(MAX_STYLE_EXTENSION_BYTES - overhead + 1)})
        ));
        assert!(!valid(
            json!({"内容": "中".repeat(MAX_STYLE_EXTENSION_BYTES / 3)})
        ));
    }

    #[test]
    fn 空间与组合样式往返保持向后兼容() {
        let mut document = serde_json::to_value(space(Owner::person("alice"), None)).unwrap();
        assert!(document.get("styles").is_none());
        let old: Space = serde_json::from_value(document.clone()).unwrap();
        assert!(old.styles.is_empty());
        assert!(old.default_style_id.is_none());

        let style = SpaceStyleSpec {
            id: "0123456789abcdef01234567".into(),
            name: "白模沙盘".into(),
            description: Some("审视空间体量".into()),
            swatch: Some("#f3efe6".into()),
            mode: Some("optimized".into()),
            rebuilt_style: Some("shapes".into()),
            visible_layers: Some(vec![StyleLayer::Scan, StyleLayer::Rebuilt]),
            filter_kinds: Some(vec![StyleEntityKind::Structure]),
            lighting: Some("studio".into()),
            background_color: Some("#f3efe6".into()),
            look: Some(SpaceStyleLook {
                strip_textures: Some(true),
                structure_color: Some([242, 238, 230]),
                object_color: None,
                tint: None,
                roughness: Some(0.92),
                metalness: Some(0.02),
                wireframe: None,
                unlit: None,
                opacity: Some(0.8),
                edge_color: Some("#80cfff".into()),
            }),
            extensions: BTreeMap::new(),
        };
        document["styles"] = json!([style]);
        document["defaultStyleId"] = json!("0123456789abcdef01234567");
        let decoded: Space = serde_json::from_value(document).unwrap();
        assert_eq!(decoded.styles.len(), 1);
        assert_eq!(
            decoded.styles[0].visible_layers,
            Some(vec![StyleLayer::Scan, StyleLayer::Rebuilt])
        );
        assert_eq!(
            decoded.styles[0].filter_kinds,
            Some(vec![StyleEntityKind::Structure])
        );
        let look = decoded.styles[0].look.as_ref().unwrap();
        assert_eq!(look.opacity, Some(0.8));
        assert_eq!(look.edge_color.as_deref(), Some("#80cfff"));
        let encoded = serde_json::to_value(look).unwrap();
        assert_eq!(encoded["edgeColor"], "#80cfff");
        assert_eq!(
            serde_json::from_value::<SpaceStyleLook>(encoded).unwrap(),
            *look
        );
        assert_eq!(
            decoded.default_style_id.as_deref(),
            Some("0123456789abcdef01234567")
        );
        assert!(
            validate_space_styles(&decoded.styles, decoded.default_style_id.as_deref()).is_ok()
        );

        let member = UniverseMember {
            space_id: "front-hall".into(),
            offset: [0, 0, 0],
            rotation: Rotation::R0,
            style_id: Some("0123456789abcdef01234567".into()),
        };
        let state = UniverseState {
            members: vec![member.clone()],
            links: vec![],
            theme_id: Some("night-district".into()),
        };
        let value = serde_json::to_value(&state).unwrap();
        let restored: UniverseState = serde_json::from_value(value).unwrap();
        assert_eq!(restored, state);
        let legacy: UniverseState = serde_json::from_value(json!({
            "members": [{"spaceId": "front-hall", "offset": [0, 0, 0], "rotation": 0}],
            "links": []
        }))
        .unwrap();
        assert_eq!(legacy.members[0].style_id, None);
        assert_eq!(legacy.theme_id, None);
    }
}
