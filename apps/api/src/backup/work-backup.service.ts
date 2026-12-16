import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import { DataSource, EntityManager, In, type Repository } from 'typeorm';
import JSZip from 'jszip';
import type {
  RestoreWorkBackupResponse,
  WorkBackup,
  WorkBackupCounts,
  WorkBackupManifest
} from '@storyforge/contracts';
import {
  WORK_BACKUP_DOWNLOAD_TTL_SECONDS,
  WORK_BACKUP_MAX_BYTES,
  WORK_BACKUP_RETENTION_COUNT,
  WORK_BACKUP_RETENTION_DAYS,
  WORK_BACKUP_SCHEMA_VERSION,
  workBackupCountsSchema,
  workBackupManifestSchema
} from '@storyforge/contracts';
import { ChapterCharacterAppearanceEntity } from '../database/chapter-character-appearance.entity';
import { ChapterDraftOriginEntity } from '../database/chapter-draft-origin.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterEntity } from '../database/character.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { PlotAnchorEventEntity } from '../database/plot-anchor-event.entity';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotGroupEntity } from '../database/plot-group.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotVersionEntity } from '../database/plot-version.entity';
import { VolumeEntity } from '../database/volume.entity';
import { WorkBackupEntity } from '../database/work-backup.entity';
import { WorkEntity } from '../database/work.entity';

export const WORK_BACKUP_DISABLED = 'WORK_BACKUP_DISABLED';
export const WORK_BACKUP_STORAGE_DIR = process.env.STORYFORGE_WORK_BACKUP_DIR ?? 'data/work-backups';
/** 签名密钥：无外部密钥配置时按进程生成（单实例部署口径） */
const DOWNLOAD_SECRET = randomBytes(32);

type Row = Record<string, unknown>;

interface BackupPayload {
  work: Row;
  volumes: Row[];
  chapters: Row[];
  plotTree: Row | null;
  plotNodes: Row[];
  plotLinks: Row[];
  plotGroups: Row[];
  plotBranches: Row[];
  plotVersions: Row[];
  anchors: Row[];
  anchorEvents: Row[];
  characters: Row[];
  characterAliases: Row[];
  characterRelations: Row[];
  characterGrowthEvents: Row[];
  appearances: Row[];
  knowledgeEntries: Row[];
  knowledgeRefs: Row[];
  draftOrigins: Row[];
}

const DATA_FILES: Array<{ key: keyof BackupPayload; file: string }> = [
  { key: 'volumes', file: 'data/volumes.ndjson' },
  { key: 'chapters', file: 'data/chapters.ndjson' },
  { key: 'plotNodes', file: 'data/plot-nodes.ndjson' },
  { key: 'plotLinks', file: 'data/plot-links.ndjson' },
  { key: 'plotGroups', file: 'data/plot-groups.ndjson' },
  { key: 'plotBranches', file: 'data/plot-branches.ndjson' },
  { key: 'plotVersions', file: 'data/plot-versions.ndjson' },
  { key: 'anchors', file: 'data/plot-anchors.ndjson' },
  { key: 'anchorEvents', file: 'data/plot-anchor-events.ndjson' },
  { key: 'characters', file: 'data/characters.ndjson' },
  { key: 'characterAliases', file: 'data/character-aliases.ndjson' },
  { key: 'characterRelations', file: 'data/character-relations.ndjson' },
  { key: 'characterGrowthEvents', file: 'data/character-growth-events.ndjson' },
  { key: 'appearances', file: 'data/chapter-appearances.ndjson' },
  { key: 'knowledgeEntries', file: 'data/knowledge-entries.ndjson' },
  { key: 'knowledgeRefs', file: 'data/knowledge-refs.ndjson' },
  { key: 'draftOrigins', file: 'data/draft-origins.ndjson' }
];

function plain(row: object): Row {
  return JSON.parse(JSON.stringify(row)) as Row;
}

function toNdjson(rows: Row[]): string {
  return rows.map((row) => JSON.stringify(row)).join('\n');
}

function parseNdjson<T extends Row>(raw: string | null): T[] {
  if (!raw) return [];
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 递归把快照/差异里的旧 id 换成新 id（只替换完整字符串匹配） */
function remapIds(value: unknown, map: Map<string, string>): unknown {
  if (typeof value === 'string') return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => remapIds(item, map));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = remapIds(item, map);
    }
    return out;
  }
  return value;
}

function collectPids(node: unknown, out = new Set<string>()): Set<string> {
  if (node === null || typeof node !== 'object') return out;
  const record = node as { type?: string; attrs?: { pid?: unknown }; content?: unknown[] };
  if (typeof record.attrs?.pid === 'string' && record.type && !['text', 'em', 'strong', 'code', 'link'].includes(record.type)) {
    out.add(record.attrs.pid);
  }
  if (Array.isArray(record.content)) {
    for (const child of record.content) collectPids(child, out);
  }
  return out;
}

function sign(payload: string): string {
  return createHmac('sha256', DOWNLOAD_SECRET).update(payload).digest('hex');
}

// 恢复按备份 JSON 原样回填，列集合由实体决定；这里放宽仓储泛型避免逐字段枚举
function rowRepo<T extends object>(
  manager: EntityManager,
  entity: new () => T
): Repository<Record<string, unknown>> {
  return manager.getRepository(entity) as unknown as Repository<Record<string, unknown>>;
}

/**
 * W25b F6 §2.13 作品备份与恢复。
 *
 * - 备份包含：作品/卷/章节正文、剧情树与版本、锚点与事件、角色/别名/关系/成长/出场、
 *   作品域知识条目与引用、草稿来源；不含 prompt / 凭据 / 密钥 / 全局知识库正文。
 * - 包格式：manifest.json + data/*.ndjson；包级 sha256 + 逐文件 checksum。
 * - 恢复默认 dryRun，只报告计数与冲突；确认后恢复到新作品 id 并做 id 重映射，不覆盖现有作品。
 * - 单包 ≤500MB；每作品保留最近 3 份 / 30 天。
 */
@Injectable()
export class WorkBackupService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async create(authorId: string, workId: string): Promise<WorkBackup> {
    const manager = this.dataSource.manager;
    const work = await this.requireWork(manager, authorId, workId);
    const repository = manager.getRepository(WorkBackupEntity);
    const backup = await repository.save(
      repository.create({
        id: randomUUID(),
        work_id: workId,
        status: 'queued',
        schema_version: WORK_BACKUP_SCHEMA_VERSION,
        file_key: null,
        size_bytes: 0,
        checksum: '',
        counts: {},
        error: null,
        created_by: authorId,
        expires_at: new Date(Date.now() + WORK_BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000)
      })
    );

    try {
      await repository.update({ id: backup.id }, { status: 'running' });
      const payload = await this.collect(manager, workId);
      const counts = this.count(payload);
      const { buffer } = await this.buildPackage(work, payload, counts);
      if (buffer.length > WORK_BACKUP_MAX_BYTES) {
        throw new UnprocessableEntityException({
          code: 'WORK_BACKUP_TOO_LARGE',
          message: '备份包超过 500MB 上限',
          size_bytes: buffer.length
        });
      }
      const fileKey = resolve(WORK_BACKUP_STORAGE_DIR, `${backup.id}.sfwork`);
      await mkdir(dirname(fileKey), { recursive: true });
      await writeFile(fileKey, buffer);
      await repository.update(
        { id: backup.id },
        {
          status: 'succeeded',
          file_key: fileKey,
          size_bytes: buffer.length,
          checksum: sha256(buffer),
          counts: counts as unknown as Record<string, number>,
          error: null
        }
      );
      await this.cleanup(manager, workId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await repository.update(
        { id: backup.id },
        {
          status: 'failed',
          error: { code: 'WORK_BACKUP_FAILED', message },
          file_key: null,
          size_bytes: 0
        }
      );
      if (error instanceof UnprocessableEntityException) throw error;
      return this.view(await repository.findOneByOrFail({ id: backup.id }));
    }
    return this.view(await repository.findOneByOrFail({ id: backup.id }));
  }

  async list(authorId: string, workId: string): Promise<WorkBackup[]> {
    await this.requireWork(this.dataSource.manager, authorId, workId);
    // 清理过期记录（文件删除失败不阻塞列表）
    await this.cleanup(this.dataSource.manager, workId, false);
    const rows = await this.dataSource.getRepository(WorkBackupEntity).find({
      where: { work_id: workId },
      order: { created_at: 'DESC' }
    });
    return rows.map((row) => this.view(row));
  }

  async get(authorId: string, workId: string, backupId: string): Promise<WorkBackup> {
    await this.requireWork(this.dataSource.manager, authorId, workId);
    const backup = await this.requireBackup(workId, backupId);
    return this.view(backup);
  }

  /** 10 分钟有效的签名下载地址；不暴露 file_key */
  async download(authorId: string, workId: string, backupId: string): Promise<{ url: string; expires_at: string }> {
    await this.requireWork(this.dataSource.manager, authorId, workId);
    const backup = await this.requireBackup(workId, backupId);
    if (backup.status !== 'succeeded' || !backup.file_key) {
      throw new NotFoundException({ code: 'WORK_BACKUP_NOT_READY', message: '备份文件尚未生成' });
    }
    const expires = Math.floor(Date.now() / 1000) + WORK_BACKUP_DOWNLOAD_TTL_SECONDS;
    const signature = sign(`${backup.id}.${expires}`);
    return {
      url: `/api/v1/works/${workId}/backups/${backup.id}/file?expires=${expires}&signature=${signature}`,
      expires_at: new Date(expires * 1000).toISOString()
    };
  }

  /** 签名文件读取；token 不匹配 403 */
  async readFile(workId: string, backupId: string, expires: number, signature: string): Promise<{ buffer: Buffer; fileName: string }> {
    if (!Number.isFinite(expires) || expires < Math.floor(Date.now() / 1000)) {
      throw new ConflictException({ code: 'WORK_BACKUP_URL_EXPIRED', message: '下载地址已过期' });
    }
    if (sign(`${backupId}.${expires}`) !== signature) {
      throw new ConflictException({ code: 'WORK_BACKUP_URL_INVALID', message: '下载签名无效' });
    }
    const backup = await this.dataSource.getRepository(WorkBackupEntity).findOneBy({ id: backupId, work_id: workId });
    if (!backup || !backup.file_key) throw new NotFoundException('备份不存在');
    const buffer = await readFile(backup.file_key);
    return { buffer, fileName: `work-${workId.slice(0, 8)}-${backup.id.slice(0, 8)}.sfwork` };
  }

  async restore(
    authorId: string,
    workId: string,
    backupId: string,
    targetWorkId: string | undefined,
    dryRun: boolean
  ): Promise<RestoreWorkBackupResponse> {
    const manager = this.dataSource.manager;
    await this.requireWork(manager, authorId, workId);
    const backup = await this.requireBackup(workId, backupId);
    if (backup.status !== 'succeeded' || !backup.file_key) {
      throw new NotFoundException({ code: 'WORK_BACKUP_NOT_READY', message: '备份文件尚未生成' });
    }
    const buffer = await readFile(backup.file_key);
    if (sha256(buffer) !== backup.checksum.trim()) {
      throw new UnprocessableEntityException({ code: 'WORK_BACKUP_CHECKSUM_MISMATCH', message: '备份包校验失败' });
    }
    const zip = await JSZip.loadAsync(buffer);
    const manifestRaw = await zip.file('manifest.json')?.async('string');
    if (!manifestRaw) {
      throw new UnprocessableEntityException({ code: 'WORK_BACKUP_MANIFEST_MISSING', message: '备份包缺少 manifest' });
    }
    let manifest: WorkBackupManifest;
    try {
      manifest = workBackupManifestSchema.parse(JSON.parse(manifestRaw));
    } catch {
      throw new UnprocessableEntityException({ code: 'WORK_BACKUP_MANIFEST_INVALID', message: '备份包 manifest 非法' });
    }
    for (const [file, checksum] of Object.entries(manifest.checksums)) {
      const content = await zip.file(file)?.async('string');
      if (content === undefined || sha256(content) !== checksum) {
        throw new UnprocessableEntityException({
          code: 'WORK_BACKUP_CHECKSUM_MISMATCH',
          message: `备份文件校验失败：${file}`
        });
      }
    }

    const payload = await this.readPayload(zip);
    const counts = this.count(payload);
    const conflicts: RestoreWorkBackupResponse['conflicts'] = [];

    if (targetWorkId) {
      const existing = await manager.getRepository(WorkEntity).findOneBy({ id: targetWorkId });
      if (existing) {
        conflicts.push({ kind: 'target_exists', message: '目标作品已存在，备份不会覆盖现有作品' });
      }
    }
    // 锚点 pid 可校验性：统计章节文档中已不存在的锚点
    const pidsByChapter = new Map<string, Set<string>>();
    for (const chapter of payload.chapters) {
      pidsByChapter.set(chapter.id as string, collectPids(chapter.document));
    }
    const missingAnchors = payload.anchors.filter((anchor) => {
      const pids = pidsByChapter.get(anchor.chapter_id as string);
      return !pids || !pids.has(anchor.paragraph_pid as string);
    }).length;
    if (missingAnchors > 0) {
      conflicts.push({
        kind: 'anchor_pid_missing',
        message: '部分锚点段落已不在章节正文中，恢复后会被标记失效',
        count: missingAnchors
      });
    }

    if (dryRun || conflicts.length > 0) {
      return { dry_run: dryRun, counts, conflicts, restored_work_id: null };
    }

    const restoredWorkId = await this.applyRestore(manager, authorId, payload, targetWorkId);
    return { dry_run: false, counts, conflicts: [], restored_work_id: restoredWorkId };
  }

  // ───────────────────────── 收集与打包 ─────────────────────────

  private async collect(manager: EntityManager, workId: string): Promise<BackupPayload> {
    const work = await manager.getRepository(WorkEntity).findOneByOrFail({ id: workId });
    const chapters = await manager.getRepository(ChapterEntity).find({
      where: { work_id: workId },
      order: { position: 'ASC' }
    });
    const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
    const characters = await manager.getRepository(CharacterEntity).find({ where: { work_id: workId } });
    const characterIds = characters.map((item) => item.id);
    const chapterIds = chapters.map((item) => item.id);

    const plotNodes = tree ? await manager.getRepository(PlotNodeEntity).find({ where: { tree_id: tree.id } }) : [];
    const plotLinks = tree ? await manager.getRepository(PlotLinkEntity).find({ where: { tree_id: tree.id } }) : [];
    const plotGroups = tree ? await manager.getRepository(PlotGroupEntity).find({ where: { tree_id: tree.id } }) : [];
    const plotBranches = tree ? await manager.getRepository(PlotBranchEntity).find({ where: { tree_id: tree.id } }) : [];
    const plotVersions = tree ? await manager.getRepository(PlotVersionEntity).find({ where: { tree_id: tree.id } }) : [];
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({ where: { work_id: workId } });
    const anchorEvents = await manager.getRepository(PlotAnchorEventEntity).find({ where: { work_id: workId } });

    return {
      work: { title: work.title, description: work.description, status: work.status, is_public: work.is_public },
      volumes: (await manager.getRepository(VolumeEntity).find({ where: { work_id: workId } })).map(plain),
      chapters: chapters.map(plain),
      plotTree: tree ? plain(tree) : null,
      plotNodes: plotNodes.map(plain),
      plotLinks: plotLinks.map(plain),
      plotGroups: plotGroups.map(plain),
      plotBranches: plotBranches.map(plain),
      plotVersions: plotVersions.map(plain),
      anchors: anchors.map(plain),
      anchorEvents: anchorEvents.map(plain),
      characters: characters.map((item) => {
        const row = plain(item);
        // 头像资产不在包内，恢复时置空避免悬空外键
        delete row.avatar_asset_id;
        return row;
      }),
      characterAliases: characterIds.length
        ? (await manager.getRepository(CharacterAliasEntity).find({ where: { character_id: In(characterIds) } })).map(plain)
        : [],
      characterRelations: await manager.getRepository(CharacterRelationEntity).find({ where: { work_id: workId } }).then((rows) => rows.map(plain)),
      characterGrowthEvents: characterIds.length
        ? (await manager.getRepository(CharacterGrowthEventEntity).find({ where: { work_id: workId } })).map(plain)
        : [],
      appearances: chapterIds.length
        ? (await manager.getRepository(ChapterCharacterAppearanceEntity).find({ where: { work_id: workId } })).map(plain)
        : [],
      knowledgeEntries: (
        await manager.getRepository(KnowledgeEntryEntity).find({ where: { work_id: workId } })
      ).map(plain),
      knowledgeRefs: (await manager.getRepository(KnowledgeWorkRefEntity).find({ where: { work_id: workId } })).map(plain),
      draftOrigins: (await manager.getRepository(ChapterDraftOriginEntity).find({ where: { work_id: workId } })).map(plain)
    };
  }

  private count(payload: BackupPayload): WorkBackupCounts {
    return workBackupCountsSchema.parse({
      volumes: payload.volumes.length,
      chapters: payload.chapters.length,
      nodes: payload.plotNodes.length,
      links: payload.plotLinks.length,
      anchors: payload.anchors.length,
      versions: payload.plotVersions.length,
      characters: payload.characters.length,
      knowledge_entries: payload.knowledgeEntries.length,
      draft_origins: payload.draftOrigins.length
    });
  }

  private async buildPackage(
    work: WorkEntity,
    payload: BackupPayload,
    counts: WorkBackupCounts
  ): Promise<{ buffer: Buffer; checksums: Record<string, string> }> {
    const zip = new JSZip();
    const checksums: Record<string, string> = {};
    const workJson = JSON.stringify(payload.work);
    zip.file('data/work.json', workJson);
    checksums['data/work.json'] = sha256(workJson);
    const treeJson = JSON.stringify(payload.plotTree);
    zip.file('data/plot-tree.json', treeJson);
    checksums['data/plot-tree.json'] = sha256(treeJson);

    for (const entry of DATA_FILES) {
      const rows = payload[entry.key] as Row[];
      const content = toNdjson(rows);
      zip.file(entry.file, content);
      checksums[entry.file] = sha256(content);
    }
    const manifest: WorkBackupManifest = {
      schema_version: WORK_BACKUP_SCHEMA_VERSION,
      kind: 'work-backup',
      work_id: work.id,
      work_title: work.title,
      created_at: new Date().toISOString(),
      counts,
      checksums
    };
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return { buffer, checksums };
  }

  private async readPayload(zip: JSZip): Promise<BackupPayload> {
    const workRaw = await zip.file('data/work.json')?.async('string');
    const treeRaw = await zip.file('data/plot-tree.json')?.async('string');
    const payload: BackupPayload = {
      work: workRaw ? (JSON.parse(workRaw) as Row) : {},
      plotTree: treeRaw ? (JSON.parse(treeRaw) as Row | null) : null,
      volumes: [],
      chapters: [],
      plotNodes: [],
      plotLinks: [],
      plotGroups: [],
      plotBranches: [],
      plotVersions: [],
      anchors: [],
      anchorEvents: [],
      characters: [],
      characterAliases: [],
      characterRelations: [],
      characterGrowthEvents: [],
      appearances: [],
      knowledgeEntries: [],
      knowledgeRefs: [],
      draftOrigins: []
    };
    for (const entry of DATA_FILES) {
      const content = await zip.file(entry.file)?.async('string');
      (payload[entry.key] as Row[]) = parseNdjson(content ?? '');
    }
    return payload;
  }

  // ───────────────────────── 恢复 ─────────────────────────

  private async applyRestore(
    manager: EntityManager,
    authorId: string,
    payload: BackupPayload,
    targetWorkId?: string
  ): Promise<string> {
    return manager.transaction(async (m) => {
      const oldTreeId = (payload.plotTree?.id as string | undefined) ?? null;
      const newWorkId = targetWorkId ?? randomUUID();
      const workRepo = rowRepo(m, WorkEntity);
      await workRepo.save(
        workRepo.create({
          id: newWorkId,
          author_id: authorId,
          title: String(payload.work.title ?? '恢复的作品').slice(0, 120),
          description: String(payload.work.description ?? ''),
          status: 'active',
          is_public: false,
          access_code: ''
        })
      );
      const newTreeId = oldTreeId ? randomUUID() : null;

      const volumeMap = new Map<string, string>();
      for (const row of payload.volumes) {
        const newId = randomUUID();
        volumeMap.set(row.id as string, newId);
        await rowRepo(m, VolumeEntity).save(
          rowRepo(m, VolumeEntity).create({ ...row, id: newId, work_id: newWorkId })
        );
      }

      const chapterMap = new Map<string, string>();
      for (const row of payload.chapters) {
        const newId = randomUUID();
        chapterMap.set(row.id as string, newId);
        await rowRepo(m, ChapterEntity).save(
          rowRepo(m, ChapterEntity).create({
            ...row,
            id: newId,
            work_id: newWorkId,
            volume_id: volumeMap.get(row.volume_id as string) ?? null
          })
        );
      }

      const nodeMap = new Map<string, string>();
      const groupMap = new Map<string, string>();
      const branchMap = new Map<string, string>();
      if (newTreeId) {
        await rowRepo(m, PlotTreeEntity).save(
          rowRepo(m, PlotTreeEntity).create({ ...(payload.plotTree as Row), id: newTreeId, work_id: newWorkId })
        );
        for (const row of payload.plotGroups) {
          const newId = randomUUID();
          groupMap.set(row.id as string, newId);
        }
        for (const row of payload.plotNodes) nodeMap.set(row.id as string, randomUUID());
        for (const row of payload.plotBranches) branchMap.set(row.id as string, randomUUID());

        for (const row of payload.plotGroups) {
          await rowRepo(m, PlotGroupEntity).save(
            rowRepo(m, PlotGroupEntity).create({ ...row, id: groupMap.get(row.id as string), tree_id: newTreeId })
          );
        }
        for (const row of payload.plotNodes) {
          await rowRepo(m, PlotNodeEntity).save(
            rowRepo(m, PlotNodeEntity).create({
              ...row,
              id: nodeMap.get(row.id as string),
              tree_id: newTreeId,
              parent_id: row.parent_id ? nodeMap.get(row.parent_id as string) ?? null : null,
              group_id: row.group_id ? groupMap.get(row.group_id as string) ?? null : null,
              branch_id: row.branch_id ? branchMap.get(row.branch_id as string) ?? null : null
            })
          );
        }
        for (const row of payload.plotBranches) {
          await rowRepo(m, PlotBranchEntity).save(
            rowRepo(m, PlotBranchEntity).create({
              ...row,
              id: branchMap.get(row.id as string),
              tree_id: newTreeId,
              parent_node_id: nodeMap.get(row.parent_node_id as string) ?? null,
              parent_branch_id: row.parent_branch_id
                ? branchMap.get(row.parent_branch_id as string) ?? null
                : null
            })
          );
        }
        // 版本快照内的旧 id 一并重映射（保持可回滚语义）
        const idMap = new Map<string, string>([
          ...chapterMap,
          ...nodeMap,
          ...groupMap,
          ...branchMap,
          ...volumeMap,
          [oldTreeId as string, newTreeId]
        ]);
        for (const row of payload.plotVersions) {
          await rowRepo(m, PlotVersionEntity).save(
            rowRepo(m, PlotVersionEntity).create({
              ...row,
              id: randomUUID(),
              tree_id: newTreeId,
              snapshot: remapIds(row.snapshot, idMap),
              diff_summary: remapIds(row.diff_summary, idMap)
            })
          );
        }
      }
      for (const row of payload.plotLinks) {
        if (!newTreeId) break;
        await rowRepo(m, PlotLinkEntity).save(
          rowRepo(m, PlotLinkEntity).create({
            ...row,
            id: randomUUID(),
            tree_id: newTreeId,
            source_id: nodeMap.get(row.source_id as string),
            target_id: nodeMap.get(row.target_id as string)
          })
        );
      }

      const anchorMap = new Map<string, string>();
      for (const row of payload.anchors) {
        if (!newTreeId) break;
        const newId = randomUUID();
        anchorMap.set(row.id as string, newId);
        await rowRepo(m, PlotNodeTextAnchorEntity).save(
          rowRepo(m, PlotNodeTextAnchorEntity).create({
            ...row,
            id: newId,
            work_id: newWorkId,
            tree_id: newTreeId,
            node_id: nodeMap.get(row.node_id as string),
            chapter_id: chapterMap.get(row.chapter_id as string)
          })
        );
      }
      for (const row of payload.anchorEvents) {
        const anchorId = anchorMap.get(row.anchor_id as string);
        if (!anchorId) continue;
        await rowRepo(m, PlotAnchorEventEntity).save(
          rowRepo(m, PlotAnchorEventEntity).create({
            ...row,
            id: randomUUID(),
            anchor_id: anchorId,
            work_id: newWorkId,
            chapter_id: chapterMap.get(row.chapter_id as string)
          })
        );
      }

      const characterMap = new Map<string, string>();
      for (const row of payload.characters) {
        const newId = randomUUID();
        characterMap.set(row.id as string, newId);
        await rowRepo(m, CharacterEntity).save(
          rowRepo(m, CharacterEntity).create({ ...row, id: newId, work_id: newWorkId, avatar_asset_id: null })
        );
      }
      for (const row of payload.characterAliases) {
        const characterId = characterMap.get(row.character_id as string);
        if (!characterId) continue;
        await rowRepo(m, CharacterAliasEntity).save(
          rowRepo(m, CharacterAliasEntity).create({
            ...row,
            id: randomUUID(),
            work_id: newWorkId,
            character_id: characterId
          })
        );
      }
      for (const row of payload.characterRelations) {
        const sourceId = characterMap.get(row.source_id as string);
        const targetId = characterMap.get(row.target_id as string);
        if (!sourceId || !targetId) continue;
        const clone: Row = {
          ...row,
          id: randomUUID(),
          work_id: newWorkId,
          source_id: sourceId,
          target_id: targetId,
          valid_from_chapter_id: row.valid_from_chapter_id
            ? chapterMap.get(row.valid_from_chapter_id as string) ?? null
            : null,
          valid_to_chapter_id: row.valid_to_chapter_id
            ? chapterMap.get(row.valid_to_chapter_id as string) ?? null
            : null
        };
        delete clone.valid_range;
        await rowRepo(m, CharacterRelationEntity).save(rowRepo(m, CharacterRelationEntity).create(clone));
      }
      for (const row of payload.characterGrowthEvents) {
        const characterId = characterMap.get(row.character_id as string);
        if (!characterId) continue;
        await rowRepo(m, CharacterGrowthEventEntity).save(
          rowRepo(m, CharacterGrowthEventEntity).create({
            ...row,
            id: randomUUID(),
            work_id: newWorkId,
            character_id: characterId,
            chapter_id: row.chapter_id ? chapterMap.get(row.chapter_id as string) ?? null : null,
            plot_node_id: row.plot_node_id ? nodeMap.get(row.plot_node_id as string) ?? null : null,
            arc_stage_id: null
          })
        );
      }
      for (const row of payload.appearances) {
        const chapterId = chapterMap.get(row.chapter_id as string);
        const characterId = characterMap.get(row.character_id as string);
        if (!chapterId || !characterId) continue;
        await rowRepo(m, ChapterCharacterAppearanceEntity).save(
          rowRepo(m, ChapterCharacterAppearanceEntity).create({
            ...row,
            id: randomUUID(),
            work_id: newWorkId,
            chapter_id: chapterId,
            character_id: characterId
          })
        );
      }

      const knowledgeMap = new Map<string, string>();
      for (const row of payload.knowledgeEntries) {
        const newId = randomUUID();
        knowledgeMap.set(row.id as string, newId);
        await rowRepo(m, KnowledgeEntryEntity).save(
          rowRepo(m, KnowledgeEntryEntity).create({
            ...row,
            id: newId,
            work_id: newWorkId,
            owner_id: authorId,
            source_entry_id: null,
            deleted_at: null
          })
        );
      }
      for (const row of payload.knowledgeRefs) {
        await rowRepo(m, KnowledgeWorkRefEntity).save(
          rowRepo(m, KnowledgeWorkRefEntity).create({
            ...row,
            id: randomUUID(),
            work_id: newWorkId,
            entry_id: row.entry_id ? knowledgeMap.get(row.entry_id as string) ?? null : null
          })
        );
      }
      for (const row of payload.draftOrigins) {
        const chapterId = chapterMap.get(row.chapter_id as string);
        if (!chapterId) continue;
        const externalSource = row.source_type !== 'manual';
        await rowRepo(m, ChapterDraftOriginEntity).save(
          rowRepo(m, ChapterDraftOriginEntity).create({
            ...row,
            id: randomUUID(),
            work_id: newWorkId,
            chapter_id: chapterId,
            // 任务/修订集未随包：保留类型但不伪造来源 id，摘要标记来源缺失
            source_id: null,
            summary: externalSource ? `${String(row.summary ?? '')}（来源缺失）`.slice(0, 200) : row.summary
          })
        );
      }
      return newWorkId;
    });
  }

  // ───────────────────────── 清理与工具 ─────────────────────────

  /** 保留最近 3 份 / 30 天；removeFiles=false 时只删过期记录 */
  private async cleanup(manager: EntityManager, workId: string, removeFiles = true): Promise<void> {
    const repository = manager.getRepository(WorkBackupEntity);
    const rows = await repository.find({ where: { work_id: workId }, order: { created_at: 'DESC' } });
    const now = Date.now();
    const removable = rows.filter((row, index) => index >= WORK_BACKUP_RETENTION_COUNT || row.expires_at.getTime() < now);
    for (const row of removable) {
      if (removeFiles && row.file_key) {
        await unlink(row.file_key).catch(() => undefined);
      }
      await repository.delete({ id: row.id });
    }
  }

  private async requireWork(manager: EntityManager, authorId: string, workId: string): Promise<WorkEntity> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
    return work;
  }

  private async requireBackup(workId: string, backupId: string): Promise<WorkBackupEntity> {
    const backup = await this.dataSource.getRepository(WorkBackupEntity).findOneBy({ id: backupId, work_id: workId });
    if (!backup) throw new NotFoundException('备份不存在');
    return backup;
  }

  private view(entity: WorkBackupEntity): WorkBackup {
    return {
      id: entity.id,
      work_id: entity.work_id,
      status: entity.status,
      schema_version: entity.schema_version,
      size_bytes: Number(entity.size_bytes),
      checksum: entity.checksum.trim(),
      counts: workBackupCountsSchema.parse({
        volumes: 0,
        chapters: 0,
        nodes: 0,
        links: 0,
        anchors: 0,
        versions: 0,
        characters: 0,
        knowledge_entries: 0,
        draft_origins: 0,
        ...(entity.counts ?? {})
      }),
      error: entity.error ?? null,
      created_at: entity.created_at.toISOString(),
      expires_at: entity.expires_at.toISOString(),
      download_ready: entity.status === 'succeeded' && Boolean(entity.file_key)
    };
  }
}
