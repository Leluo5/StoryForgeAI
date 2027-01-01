// 版本快照的保留期 note 标记（单一事实源）：version.service 写入、collab-retention 识别。
// 这两类快照属于「回滚快照」，保留期清理永不删除（07 协作与治理 D-7=A / T4.3）。

/** 回滚前自动快照当前正文（不关联回滚修订集，记录回滚前状态） */
export const ROLLBACK_PRE_SNAPSHOT_NOTE = '回滚前自动快照';

/** 回滚确认后的正文快照（关联回滚修订集） */
export const ROLLBACK_POST_SNAPSHOT_NOTE = '回滚后快照';
