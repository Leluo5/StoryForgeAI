// M5 T01/T02：千章数据集 seed（幂等）。默认 10 卷 × 100 章 = 1,000 章。
// 通过公开 API 创建，保证文档、字数、层级都是真实数据；重复执行只补缺。
import { ensureWork, jsonOf, log, mapLimit, saveResult } from './lib.mjs';

const TITLE = 'M5 千章数据集';
const VOLUMES = Number(process.env.M5_THOUSAND_VOLUMES ?? 10);
const PER_VOLUME = Number(process.env.M5_THOUSAND_PER_VOLUME ?? 100);

export async function seedThousandChapters(client) {
  const work = await ensureWork(client, TITLE, 'M5-07 千级章节导航性能数据集');
  const tree = await jsonOf(await client.request(`/works/${work.id}/tree`));
  const volumeByTitle = new Map(tree.volumes.map((volume) => [volume.title, volume]));

  const volumePlans = Array.from({ length: VOLUMES }, (_, index) => {
    const title = `第${index + 1}卷`;
    return { index, title, existing: volumeByTitle.get(title) };
  });

  for (const plan of volumePlans) {
    if (!plan.existing) {
      plan.existing = await jsonOf(await client.request(`/works/${work.id}/volumes`, {
        method: 'POST',
        body: { title: plan.title }
      }));
    }
  }

  const chapterByVolume = new Map();
  for (const chapter of tree.chapters) {
    const list = chapterByVolume.get(chapter.volume_id) ?? [];
    list.push(chapter);
    chapterByVolume.set(chapter.volume_id, list);
  }

  const tasks = [];
  for (const plan of volumePlans) {
    const existing = new Set((chapterByVolume.get(plan.existing.id) ?? []).map((chapter) => chapter.title));
    for (let n = 1; n <= PER_VOLUME; n += 1) {
      const title = `第${plan.index + 1}卷第${n}章`;
      if (!existing.has(title)) tasks.push({ volumeId: plan.existing.id, title });
    }
  }

  log(`千章数据集：已有 ${tree.chapters.length} 章，待补 ${tasks.length} 章`);
  await mapLimit(tasks, 8, (task) =>
    client.request(`/works/${work.id}/volumes/${task.volumeId}/chapters`, {
      method: 'POST',
      body: { title: task.title }
    })
  );

  const finalTree = await jsonOf(await client.request(`/works/${work.id}/tree`));
  const middle = finalTree.chapters[Math.floor(finalTree.chapters.length / 2)];
  const summary = {
    workId: work.id,
    workTitle: work.title,
    volumes: finalTree.volumes.length,
    chapters: finalTree.chapters.length,
    middleChapterId: middle?.id ?? null,
    generatedAt: new Date().toISOString()
  };
  saveResult('seed-thousand', summary);
  log(`千章数据集就绪：${summary.volumes} 卷 / ${summary.chapters} 章`);
  return summary;
}
