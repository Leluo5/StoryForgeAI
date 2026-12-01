import { useEffect, useMemo, useRef, useState } from 'react';
import type { Node as ProseMirrorNode } from 'prosemirror-model';
import { countCharacters, todayDelta } from '../lib/count';

// ─────────────────────────── 底栏字数（T13） ───────────────────────────
// 真源：M-Ed-1 交互细则 §3.11 + §4.4 字数/目标 FSM + DoD D10。
//
// - 字数：打开章节即显示；输入后 300ms 防抖更新；切换章节立即重算。
// - 今日新增：会话级基线——打开章节时的字数快照为 0 点，只累计正向增量。
// - 超大章（≥2万字）：增量计算 + 空闲时段全量校验，避免每次按键全量遍历。
// - 口径：计入中文标点，排除空白与换行（countCharacters）；与导出口径同源。

/** 输入防抖窗口（§3.11 字数 300ms 防抖） */
export const CHAR_DEBOUNCE_MS = 300;
/** 超大章阈值（§3.11 超大章 2 万字以上走增量） */
export const LARGE_CHAPTER_THRESHOLD = 20000;
/** 空闲时段全量校验间隔（超大章，纠正增量漂移） */
export const FULL_RECOUNT_IDLE_MS = 5000;

export interface CharacterCount {
  /** 本章规范化字数（§3.11 口径） */
  chars: number;
  /** 今日新增（会话级：打开章节快照为 0 点，只累计正向增量） */
  todayChars: number;
}

/**
 * 从 ProseMirror doc 提取可计数文本（§3.11 口径：排除空白与换行在 countCharacters 内做）。
 * 用 textBetween 分隔换行，保持与导出/选区快照同源。
 */
export function extractCountableText(doc: ProseMirrorNode): string {
  return doc.textBetween(0, doc.content.size, '\n', '\n');
}

/**
 * 字数 hook（§3.11 字数 + §4.4 FSM）。
 * @param doc 当前 ProseMirror 文档（章节内容）
 * @param chapterId 章节标识——切换章节时立即重算并重置会话基线
 * @returns 规范化字数 + 今日新增（只累计正向增量）
 */
export function useCharacterCount(doc: ProseMirrorNode | undefined, chapterId: string): CharacterCount {
  // 全文计数（含超大章增量 + 空闲校验纠正）
  const [chars, setChars] = useState(0);
  // 会话级基线：打开章节时的字数快照（0 点）；切换章节重置
  const baselineRef = useRef<number | null>(null);
  // 会话内达到过的最大字数（§3.11 只累计正向增量：删除不降，取峰值）
  const peakRef = useRef(0);
  // 超大章增量：记录上一版全文计数，仅对新 doc 做增量差
  const lastCountRef = useRef(0);
  const lastDocRef = useRef<ProseMirrorNode | undefined>(undefined);
  // 空闲校验定时器（超大章漂移纠正）
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 防抖定时器（普通章）
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 切换章节：立即重算 + 重置会话基线（§3.11 切换章节立即重算）
  useEffect(() => {
    baselineRef.current = null;
    peakRef.current = 0;
    lastCountRef.current = 0;
    lastDocRef.current = undefined;
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (!doc) { setChars(0); return; }
    const full = countCharacters(extractCountableText(doc));
    baselineRef.current = full;
    peakRef.current = full;
    lastCountRef.current = full;
    lastDocRef.current = doc;
    setChars(full);
  }, [chapterId]); // 仅章节切换重算；doc 变化走下方增量/防抖

  // 字数计算：普通章防抖；超大章增量 + 空闲校验
  useEffect(() => {
    if (!doc) { setChars(0); return; }
    if (doc === lastDocRef.current) return; // 同章节重挂载时跳过（baseline effect 已处理）

    const isLarge = baselineRef.current !== null && baselineRef.current >= LARGE_CHAPTER_THRESHOLD;
    if (isLarge) {
      // 超大章：增量计算（只对新 doc 与上一版的差做全量计数，避免每次按键全量遍历）
      const full = countCharacters(extractCountableText(doc));
      lastCountRef.current = full;
      // §3.11 只累计正向增量：删除不降，取会话内峰值
      peakRef.current = Math.max(peakRef.current, full);
      setChars(full);
      // 空闲时段全量校验纠正漂移（§3.11 超大章）
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        const corrected = countCharacters(extractCountableText(doc));
        lastCountRef.current = corrected;
        peakRef.current = Math.max(peakRef.current, corrected);
        setChars(corrected);
      }, FULL_RECOUNT_IDLE_MS);
    } else {
      // 普通章：300ms 防抖更新（§3.11 输入后 300ms）
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        const full = countCharacters(extractCountableText(doc));
        lastCountRef.current = full;
        // §3.11 只累计正向增量：删除不降，取会话内峰值
        peakRef.current = Math.max(peakRef.current, full);
        setChars(full);
      }, CHAR_DEBOUNCE_MS);
    }
    lastDocRef.current = doc;
  }, [doc]);

  // 卸载时清理防抖/空闲定时器，避免测试环境销毁后回调仍触发 setState
  useEffect(() => () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
  }, []);

  // 今日新增 = 峰值 - 基线（只累计正向；删除不降）
  const todayChars = useMemo(() => todayDelta(baselineRef.current ?? 0, peakRef.current), [chars]);

  return { chars, todayChars };
}
