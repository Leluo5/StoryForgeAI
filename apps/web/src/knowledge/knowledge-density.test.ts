// W18 T05 列表密度纯函数测试（知识库密度与粘性详情头交互 §1.3）
import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_DENSITY_KEY,
  densityLimits,
  isKnowledgeDensity,
  readKnowledgeDensity,
  writeKnowledgeDensity,
  type DensityStorage
} from './knowledge-density';

function memoryStorage(initial: Record<string, string> = {}): DensityStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    }
  };
}

describe('knowledge density', () => {
  it('默认舒适，非法值同样回退舒适', () => {
    expect(readKnowledgeDensity(memoryStorage())).toBe('comfortable');
    expect(readKnowledgeDensity(memoryStorage({ [KNOWLEDGE_DENSITY_KEY]: 'huge' }))).toBe('comfortable');
  });

  it('读取合法偏好', () => {
    expect(readKnowledgeDensity(memoryStorage({ [KNOWLEDGE_DENSITY_KEY]: 'compact' }))).toBe('compact');
    expect(readKnowledgeDensity(memoryStorage({ [KNOWLEDGE_DENSITY_KEY]: 'title' }))).toBe('title');
  });

  it('写入偏好后可读回，写入失败不抛错', () => {
    const storage = memoryStorage();
    writeKnowledgeDensity('compact', storage);
    expect(storage.data[KNOWLEDGE_DENSITY_KEY]).toBe('compact');
    expect(readKnowledgeDensity(storage)).toBe('compact');

    const broken: DensityStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      }
    };
    expect(() => writeKnowledgeDensity('title', broken)).not.toThrow();
  });

  it('密度展示上限：舒适 3/3 带预览，紧凑 2/2 无预览，仅标题 0/0 无预览', () => {
    expect(densityLimits('comfortable')).toEqual({ tags: 3, flags: 3, preview: true });
    expect(densityLimits('compact')).toEqual({ tags: 2, flags: 2, preview: false });
    expect(densityLimits('title')).toEqual({ tags: 0, flags: 0, preview: false });
  });

  it('类型守卫只接受三档', () => {
    expect(isKnowledgeDensity('comfortable')).toBe(true);
    expect(isKnowledgeDensity('compact')).toBe(true);
    expect(isKnowledgeDensity('title')).toBe(true);
    expect(isKnowledgeDensity('loose')).toBe(false);
    expect(isKnowledgeDensity(null)).toBe(false);
  });
});
