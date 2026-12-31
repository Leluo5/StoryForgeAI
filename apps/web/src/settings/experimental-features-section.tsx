import { useState, useSyncExternalStore, type JSX } from 'react';
import {
  clearLocalFeatureFlag,
  hasLocalFeatureFlag,
  readFeatureFlag,
  setLocalFeatureFlag
} from '../editor/feature-flags';
import { getRuntimeFlagsState, subscribeRuntimeFlags } from '../editor/runtime-flags-client';
import { EXPERIMENTAL_FEATURES, type ExperimentalFeature } from './experimental-features';

// ─────────────────── 实验功能分组（R-2 实验功能设置入口） ───────────────────
// 由设置页在 ready 态挂载，只在 settings.experimental 开启时渲染；关时整节不渲染、零请求。
// 每行一个纯前端默认关能力：改动即时写本机 localStorage，不进页面「未保存 / 保存更改」流程、不调任何接口。
// 读取优先级不变（服务端 > 本机 > 默认）：这里列的都是纯前端键，本机值即生效值。

function ExperimentalFeatureCard({ feature }: { feature: ExperimentalFeature }): JSX.Element {
  // 本机值只由本行写入：以行内状态镜像 localStorage，读取本身非响应式
  const [enabled, setEnabled] = useState(() => readFeatureFlag(feature.key));
  const [customized, setCustomized] = useState(() => hasLocalFeatureFlag(feature.key));
  const inputId = `experimental-input-${feature.key}`;

  return (
    <article
      id={`experimental-${feature.key}`}
      className="settings-card settings-card--experimental"
      aria-label={feature.label}
    >
      <header className="settings-card__head">
        <div className="settings-card__title-row">
          <h3 className="settings-card__title">{feature.label}</h3>
          <span className="settings-badge">批次 {feature.batch}</span>
          {customized && <span className="settings-badge settings-badge--override">已修改</span>}
        </div>
        <code className="settings-card__key">{feature.key}</code>
      </header>

      <p className="settings-card__desc">{feature.description}</p>

      <div className="settings-card__control">
        <label className="settings-card__switch" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            aria-label={feature.label}
            checked={enabled}
            onChange={(event) => {
              setLocalFeatureFlag(feature.key, event.target.checked);
              setEnabled(event.target.checked);
              setCustomized(true);
            }}
          />
          <span>{enabled ? '开启' : '关闭'}</span>
        </label>
        <span className="settings-card__hint">即时写入本浏览器，无需保存</span>
      </div>

      {customized && (
        <footer className="settings-card__footer">
          <button
            type="button"
            className="settings-link-button"
            onClick={() => {
              clearLocalFeatureFlag(feature.key);
              setEnabled(readFeatureFlag(feature.key));
              setCustomized(false);
            }}
          >
            恢复默认
          </button>
        </footer>
      )}
    </article>
  );
}

export function ExperimentalFeaturesSection(): JSX.Element | null {
  // 订阅运行态快照：settings.experimental 是 dual 键，快照到达 / 重拉时需重新判定是否渲染
  useSyncExternalStore(subscribeRuntimeFlags, getRuntimeFlagsState, getRuntimeFlagsState);
  // 服务端快照已下发时以服务端为准；未下发（含 RUNTIME_FLAGS_ENABLED=false）回落本机值与默认值
  if (!readFeatureFlag('settings.experimental')) return null;

  return (
    <section className="settings-section settings-experimental" aria-labelledby="settings-experimental-title">
      <h2 id="settings-experimental-title">实验功能（{EXPERIMENTAL_FEATURES.length}）</h2>
      <p className="settings-section__hint">
        实验功能只在本浏览器生效，切换即时写入，不需要保存；离开设置页后生效，侧栏等常驻区域需刷新页面。归属批次以灰度放量计划为准。
      </p>
      <div className="settings-experimental__actions">
        <button type="button" className="settings-button" onClick={() => { window.location.reload(); }}>
          刷新页面
        </button>
      </div>
      <div className="settings-group__cards">
        {EXPERIMENTAL_FEATURES.map((feature) => (
          <ExperimentalFeatureCard key={feature.key} feature={feature} />
        ))}
      </div>
    </section>
  );
}
