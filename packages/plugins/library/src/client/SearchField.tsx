/** 资料库统一的搜索输入框：放大镜图标 + 输入框，样式由 `.wd-search` 单一维护。 */
export interface SearchFieldProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly placeholder: string
  readonly autoFocus?: boolean
}

export function SearchField({ value, onChange, placeholder, autoFocus }: SearchFieldProps) {
  return (
    <label className="wd-search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} aria-hidden="true">
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4 4" strokeLinecap="round" />
      </svg>
      <input
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={event => onChange(event.currentTarget.value)}
      />
    </label>
  )
}
