// W18 T05 知识库列表密度（知识库密度与粘性详情头交互 §一）
// 真源：docs/01-产品与设计/知识库密度与粘性详情头交互.md §1.3。
//
// 纯函数 + 常量，不依赖 React；storage 可注入以便测试。
// 密度是作者本机偏好，不写服务端；切换密度不重新请求列表，仅切 CSS。

export const KNOWLEDGE_DENSITY_KEY = 'kb.list.density';

export type KnowledgeDensity = 'comfortable' | 'compact' | 'title';

export const KNOWLEDGE_DENSITY_OPTIONS: ReadonlyArray<{ value: KnowledgeDensity; label: string }> = [
  { value: 'comfortable', label: '舒适' },
  { value: 'compact', label: '紧凑' },
  { value: 'title', label: '仅标题' }
];

const DENSITY_VALUES: readonly string[] = KNOWLEDGE_DENSITY_OPTIONS.map((option) => option.value);

export function isKnowledgeDensity(value: unknown): value is KnowledgeDensity {
  return typeof value === 'string' && DENSITY_VALUES.includes(value);
}

/** 密度对应的展示上限：标签数与状态簇数量（标题档不展示） */
export function densityLimits(density: KnowledgeDensity): { tags: number; flags: number; preview: boolean } {
  if (density === 'title') return { tags: 0, flags: 0, preview: false };
  if (density === 'compact') return { tags: 2, flags: 2, preview: false };
  return { tags: 3, flags: 3, preview: true };
}

export interface DensityStorage {
  getItem(key: string): string | null;
  setItem?(key: string, value: string): void;
}

/** 读取密度偏好：非法值回退舒适 */
export function readKnowledgeDensity(storage?: DensityStorage): KnowledgeDensity {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return 'comfortable';
  const raw = store.getItem(KNOWLEDGE_DENSITY_KEY);
  return isKnowledgeDensity(raw) ? raw : 'comfortable';
}

/** 写入密度偏好（忽略写入失败，如隐私模式配额异常） */
export function writeKnowledgeDensity(value: KnowledgeDensity, storage?: DensityStorage): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store?.setItem) return;
  try {
    store.setItem(KNOWLEDGE_DENSITY_KEY, value);
  } catch {
    // 本机偏好写入失败不影响当前视图
  }
}
