/**
 * 「悬浮球设置」页：把原先挤在通用设置里的悬浮球开关、默认面板模式与
 * 页面分析助手配置独立成一页，数据源仍是各插件已公开的同源接口。
 *
 * 交互约定：
 * - 悬浮球关闭时只保留开关本身，其余配置整组不展示（需要先开启悬浮球）。
 * - 页面分析助手的具体配置跟随「默认面板模式」，只有选中该模式时才展开。
 */

import * as React from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { EMPTY_CATALOG, expertPatch, fetchPanelCatalog, type PanelCatalog } from './catalog.js'
import {
  BALL_SCALE_DEFAULT, BALL_SCALE_MAX, BALL_SCALE_MIN, PANEL_MODES, clampBallScale,
  evaluateWebModeAvailability, isPanelMode, readDefaultPanelMode, readWebModeConfig,
  writeDefaultPanelMode, writeWebModeConfig,
  type PanelMode, type WebApproach, type WebModeConfig,
} from '../settings-contract.js'

declare global {
  interface Window {
    workdshShell?: {
      getFloatingBallEnabled?: () => Promise<boolean>
      setFloatingBallEnabled?: (enabled: boolean) => Promise<boolean>
      getFloatingBallScale?: () => Promise<number>
      setFloatingBallScale?: (scale: number) => Promise<number>
    }
  }
}

interface SelectOption {
  readonly value: string
  readonly label: string
  readonly note?: string
}

/** 从本页跳到对应功能页的入口；缺省表示目标插件未安装，入口不渲染。 */
export interface SettingJumps {
  readonly skills?: () => void
  readonly experts?: () => void
  readonly models?: () => void
}

/** 行内跳转入口：文字 + 箭头图标。 */
function JumpLink(props: {
  readonly label: string
  readonly onClick?: () => void
}): React.ReactElement | null {
  if (props.onClick === undefined) return null
  return (
    <button className="tset-jump" type="button" onClick={props.onClick}>
      {props.label}
      <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <path d="M4 2.6h5.4V8M9.2 2.8 2.8 9.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  )
}

/** 轻量下拉：与设置页其它行保持同一档高度与圆角，不引入额外依赖。 */
function SettingsSelect(props: {
  readonly value: string
  readonly placeholder: string
  readonly options: readonly SelectOption[]
  readonly disabled?: boolean
  readonly onChange: (value: string) => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  React.useEffect(() => {
    if (!open) return undefined
    const close = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node) === true) return
      setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const current = props.options.find(option => option.value === props.value)
  return (
    <div className="tset-select-root" ref={rootRef}>
      <button
        className="tset-select"
        type="button"
        disabled={props.disabled}
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        <span className="tset-select-value" data-empty={current === undefined}>{current?.label ?? props.placeholder}</span>
        <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <path d="m3 4.6 3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div className="tset-select-menu" role="listbox">
          {props.options.map(option => (
            <button
              key={option.value}
              className="tset-select-option"
              type="button"
              role="option"
              aria-selected={option.value === props.value}
              onClick={() => { setOpen(false); props.onChange(option.value) }}
            >
              <span className="tset-select-value">{option.label}</span>
              {option.note === undefined ? null : <span className="tset-select-note">{option.note}</span>}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function SettingsSegmented(props: {
  readonly value: WebApproach
  readonly disabled?: boolean
  readonly onChange: (value: WebApproach) => void
}): React.ReactElement {
  const options: readonly { readonly value: WebApproach; readonly label: string }[] = [
    { value: 'skill', label: '技能' },
    { value: 'expert', label: '专家' },
  ]
  return (
    <div className="tset-seg" role="group" aria-label="默认方式">
      {options.map(option => (
        <button
          key={option.value}
          className="tset-seg-item"
          type="button"
          data-active={option.value === props.value}
          disabled={props.disabled}
          onClick={() => props.onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** 目录一次读取；失败原因交给可用性判定逐条展示。 */
async function loadCatalog(): Promise<PanelCatalog> {
  try {
    return await fetchPanelCatalog()
  } catch (error) {
    return {
      ...EMPTY_CATALOG,
      error: error instanceof Error ? error.message : '无法读取本地技能、专家与模型列表。',
    }
  }
}

export function FloatingBallSettingSection(props: { readonly jumps?: SettingJumps }): React.ReactElement {
  const jumps = props.jumps ?? {}
  const shell = window.workdshShell
  const [enabled, setEnabled] = React.useState<boolean | undefined>(undefined)
  const [busy, setBusy] = React.useState(false)
  const [ballScale, setBallScale] = React.useState<number>(BALL_SCALE_DEFAULT)
  const ballScaleRef = React.useRef<number>(BALL_SCALE_DEFAULT)
  const [defaultMode, setDefaultMode] = React.useState<PanelMode>(() => readDefaultPanelMode(window.localStorage))
  const [webConfig, setWebConfig] = React.useState<WebModeConfig>(() => readWebModeConfig(window.localStorage))
  const [catalog, setCatalog] = React.useState<PanelCatalog>(EMPTY_CATALOG)

  React.useEffect(() => {
    if (shell?.getFloatingBallEnabled === undefined) {
      setEnabled(true)
      return undefined
    }
    let alive = true
    void shell.getFloatingBallEnabled()
      .then((value) => { if (alive) setEnabled(value) })
      .catch(() => { if (alive) setEnabled(true) })
    return () => { alive = false }
  }, [shell])

  React.useEffect(() => {
    let alive = true
    void loadCatalog().then((next) => { if (alive) setCatalog(next) })
    return () => { alive = false }
  }, [])

  // 悬浮球比例由载体持有：打开页面时读一次，拖动时本地即时显示、松手再落盘。
  React.useEffect(() => {
    if (shell?.getFloatingBallScale === undefined) return undefined
    let alive = true
    void shell.getFloatingBallScale()
      .then((value) => {
        if (!alive) return
        const next = clampBallScale(value)
        ballScaleRef.current = next
        setBallScale(next)
      })
      .catch(() => { /* 读取失败保持默认 100% */ })
    return () => { alive = false }
  }, [shell])

  const applyBallScale = (value: number): void => {
    const next = clampBallScale(value)
    ballScaleRef.current = next
    setBallScale(next)
  }
  const commitBallScale = (): void => {
    void shell?.setFloatingBallScale?.(ballScaleRef.current)
      .then((value) => { applyBallScale(value) })
      .catch(() => { /* 落盘失败保留当前显示，下次拖动会重试 */ })
  }

  const availability = evaluateWebModeAvailability(webConfig, catalog)
  // 悬浮球未开启（或状态未读到时）不展示任何配置，避免配置了却不生效。
  const ballOff = enabled === false
  const patchWeb = (patch: Partial<WebModeConfig>): void => {
    setWebConfig(writeWebModeConfig(window.localStorage, patch))
  }
  const skillOptions: SelectOption[] = [
    { value: '', label: '未选择技能' },
    ...catalog.skills.map(skill => ({ value: skill.name, label: skill.label, note: '本地技能' })),
  ]
  const expertOptions: SelectOption[] = [
    { value: '', label: '未选择专家' },
    ...catalog.experts.map(expert => ({ value: expert.id, label: expert.label, note: '本地专家' })),
  ]
  const modelOptions: SelectOption[] = [
    { value: '', label: '未选择模型' },
    ...catalog.models.map(model => ({
      value: model.key,
      label: model.label,
      note: model.multimodal ? '多模态' : '不支持多模态',
    })),
  ]
  const selectedModel = catalog.models.find(entry => entry.key === webConfig.modelKey)

  return (
    <section className="tset-page" data-testid="workdsh-tongyun-mini-assistant-setting">
      <h1 className="tset-title">桌面悬浮球</h1>

      <div className="tset-row">
        <div className="tset-row-text">
          <div className="tset-row-title">悬浮球</div>
          <div className="tset-row-desc">开启后显示悬浮球，可随时打开悬浮助手面板</div>
        </div>
        <Switch
          checked={enabled !== false}
          disabled={busy || enabled === undefined}
          label="悬浮球"
          onChange={(next) => {
            setBusy(true)
            setEnabled(next)
            void (shell?.setFloatingBallEnabled?.(next) ?? Promise.resolve(next))
              .then((value) => setEnabled(value))
              .catch(() => setEnabled(!next))
              .finally(() => setBusy(false))
          }}
        />
      </div>

      {ballOff ? null : (
        <>
          <div className="tset-row">
            <div className="tset-row-text">
              <div className="tset-row-title">悬浮球大小</div>
              <div className="tset-row-desc">调整桌面悬浮球的显示大小，窗口与图标会同步变化</div>
            </div>
            <div className="tset-size">
              <button
                className="tset-reset"
                type="button"
                disabled={ballScale === BALL_SCALE_DEFAULT}
                onClick={() => { applyBallScale(BALL_SCALE_DEFAULT); commitBallScale() }}
              >
                重置
              </button>
              <span className="tset-size-value">{ballScale}%</span>
              <input
                className="tset-range"
                type="range"
                min={BALL_SCALE_MIN}
                max={BALL_SCALE_MAX}
                step={1}
                value={ballScale}
                aria-label="悬浮球大小"
                style={{
                  background: `linear-gradient(to right, #1f2330 0 ${(ballScale - BALL_SCALE_MIN) / (BALL_SCALE_MAX - BALL_SCALE_MIN) * 100}%, #e3e6ea ${(ballScale - BALL_SCALE_MIN) / (BALL_SCALE_MAX - BALL_SCALE_MIN) * 100}% 100%)`,
                }}
                onChange={(event) => applyBallScale(Number(event.currentTarget.value))}
                onPointerUp={commitBallScale}
                onKeyUp={commitBallScale}
                onBlur={commitBallScale}
              />
              <span className="tset-size-max">{BALL_SCALE_MAX}%</span>
            </div>
          </div>

          <div className="tset-row">
            <div className="tset-row-text">
              <div className="tset-row-title">默认面板模式</div>
              <div className="tset-row-desc">通过悬浮球打开面板时使用的模式，下次打开浮窗时生效</div>
            </div>
            <SettingsSelect
              value={defaultMode}
              placeholder="请选择"
              options={PANEL_MODES.map(mode => ({
                value: mode.value,
                label: mode.label,
                note: mode.value === 'web' && !availability.available ? '当前不可用' : undefined,
              }))}
              onChange={(value) => {
                if (!isPanelMode(value)) return
                setDefaultMode(writeDefaultPanelMode(window.localStorage, value))
              }}
            />
          </div>

          {defaultMode === 'web' ? (
            <>
              <div className="tset-group-title">页面分析助手</div>
              <div className="tset-group">
                <div className="tset-row">
                  <div className="tset-row-text">
                    <div className="tset-row-title">默认方式</div>
                    <div className="tset-row-desc">决定页面分析模式绑定本地技能还是本地专家</div>
                  </div>
                  <SettingsSegmented value={webConfig.approach} onChange={approach => patchWeb({ approach })} />
                </div>

                {webConfig.approach === 'skill' ? (
                  <div className="tset-row">
                    <div className="tset-row-text">
                      <div className="tset-row-title">
                        默认技能
                        <JumpLink label="去技能页" onClick={jumps.skills} />
                      </div>
                      <div className="tset-row-desc">来自「专家 · 技能 · 连接器 → 本地技能」</div>
                    </div>
                    <SettingsSelect
                      value={webConfig.skillName}
                      placeholder={catalog.loaded ? '未选择技能' : '正在读取本地技能…'}
                      options={skillOptions}
                      onChange={value => patchWeb({ skillName: value })}
                    />
                  </div>
                ) : (
                  <div className="tset-row">
                    <div className="tset-row-text">
                      <div className="tset-row-title">
                        默认专家
                        <JumpLink label="去专家页" onClick={jumps.experts} />
                      </div>
                      <div className="tset-row-desc">来自「专家 · 技能 · 连接器 → 专家」的本地专家</div>
                    </div>
                    <SettingsSelect
                      value={webConfig.expertId}
                      placeholder={catalog.loaded ? '未选择专家' : '正在读取本地专家…'}
                      options={expertOptions}
                      onChange={value => patchWeb(expertPatch(value, catalog.experts))}
                    />
                  </div>
                )}

                <div className="tset-row">
                  <div className="tset-row-text">
                    <div className="tset-row-title">
                      多模态模型
                      <JumpLink label="去模型管理" onClick={jumps.models} />
                    </div>
                    <div className="tset-row-desc">页面分析模式必须使用多模态模型（普通文本模型不可用）</div>
                  </div>
                  <SettingsSelect
                    value={webConfig.modelKey}
                    placeholder={catalog.loaded ? '未选择模型' : '正在读取本机模型…'}
                    options={modelOptions}
                    onChange={(value) => {
                      const model = catalog.models.find(entry => entry.key === value)
                      patchWeb({ modelKey: value, modelLabel: model?.label ?? '' })
                    }}
                  />
                </div>
              </div>

              <div className="tset-banner" data-state={availability.available ? 'ok' : 'bad'}>
                {availability.available ? (
                  <div>
                    页面分析助手可用：
                    {webConfig.approach === 'skill'
                      ? `默认技能「${webConfig.skillName}」`
                      : `默认专家「${webConfig.expertName || webConfig.expertId}」`}
                    {' · '}
                    多模态模型「{selectedModel?.label ?? webConfig.modelLabel}」
                  </div>
                ) : (
                  <div>
                    <div className="tset-banner-title">页面分析助手当前不可用</div>
                    <ul>
                      {availability.reasons.map(reason => <li key={reason}>{reason}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </>
      )}
    </section>
  )
}
