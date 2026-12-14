// M3c-6 共享章序工具（技术方案 §5.1）：A / B / D / F 四组共用，避免四套章序口径。
// 口径：卷 position 优先，再按章 position；缺卷或章序的章节标记 unknown，不参与连续判断（§5.1 末段）。

export interface ChapterOrderVolume {
  id: string;
  position: number;
}

export interface ChapterOrderChapter {
  id: string;
  volume_id: string;
  position: number;
}

/**
 * 返回 chapterId → 章序（0 起连续）的映射。
 * 缺卷（volume 不存在）或无 position 的章节不入映射，视为 unknown：
 * 调用方用 has() 判断，unknown 章节不参与 HK-01 / HK-02 / HK-03 的连续判断（设计 §5.3）。
 */
export function buildChapterOrder(
  volumes: ChapterOrderVolume[],
  chapters: ChapterOrderChapter[]
): Map<string, number> {
  const volumePosition = new Map<string, number>();
  for (const volume of volumes) volumePosition.set(volume.id, volume.position);

  const entries: Array<{ id: string; volumePosition: number; chapterPosition: number }> = [];
  for (const chapter of chapters) {
    const volPos = volumePosition.get(chapter.volume_id);
    if (volPos === undefined) continue;
    entries.push({ id: chapter.id, volumePosition: volPos, chapterPosition: chapter.position });
  }
  // 稳定排序：同卷同章序保持输入顺序，避免猜测相对位置
  entries.sort(
    (a, b) => a.volumePosition - b.volumePosition || a.chapterPosition - b.chapterPosition
  );

  const order = new Map<string, number>();
  entries.forEach((entry, index) => order.set(entry.id, index));
  return order;
}

/** 章节是否已有明确章序（false 即 unknown，不参与体检连续判断） */
export function hasChapterOrder(order: Map<string, number>, chapterId: string): boolean {
  return order.has(chapterId);
}
