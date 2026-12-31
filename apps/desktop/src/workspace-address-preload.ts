/** Address settings dialog bridge and DOM rendering (no inline scripts in the page). */
import { contextBridge, ipcRenderer } from 'electron'

export interface WorkspaceAddressItem {
  workspaceId: string
  workspacePath: string
  name: string
}

const api = {
  load: (): Promise<WorkspaceAddressItem[]> => ipcRenderer.invoke('workdsh:workspace-address-load'),
  pick: (current: string): Promise<string | undefined> => ipcRenderer.invoke('workdsh:workspace-address-pick', current),
  save: (rows: WorkspaceAddressItem[]): Promise<{ ok: boolean, error?: string }> =>
    ipcRenderer.invoke('workdsh:workspace-address-save', rows),
  close: (): Promise<void> => ipcRenderer.invoke('workdsh:workspace-address-close'),
}
contextBridge.exposeInMainWorld('workdshWorkspaceAddress', api)

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}

function setError(message: string): void {
  const error = element<HTMLElement>('error')
  error.classList.remove('ok')
  error.textContent = message
}

function setSuccess(message: string): void {
  const error = element<HTMLElement>('error')
  error.classList.add('ok')
  error.textContent = message
}

function setSaving(save: HTMLButtonElement, cancel: HTMLButtonElement, saving: boolean): void {
  save.disabled = saving
  cancel.disabled = saving
  if (saving) {
    const spinner = document.createElement('span')
    spinner.className = 'spinner'
    spinner.setAttribute('aria-hidden', 'true')
    save.textContent = ''
    save.appendChild(spinner)
    save.appendChild(document.createTextNode('保存中…'))
  } else {
    save.textContent = '保存'
  }
}

/** 与官方 workspaceDisplayTitle 一致：first-use 的 default-workspace 标题显示为「默认工作区」。 */
function displayWorkspaceTitle(name: string): string {
  if (name === 'default-workspace') return '默认工作区'
  return name || '工作区'
}

function render(rows: WorkspaceAddressItem[]): void {
  const list = element<HTMLElement>('list')
  list.textContent = ''
  if (rows.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = '暂无工作区'
    list.appendChild(empty)
    return
  }
  for (const row of rows) {
    const box = document.createElement('div')
    box.className = 'row'
    const originalName = row.name || '工作区'
    const originalDisplay = displayWorkspaceTitle(row.name)

    const nameRow = document.createElement('label')
    nameRow.className = 'name-row'
    const nameLabel = document.createElement('span')
    nameLabel.className = 'name-label'
    nameLabel.textContent = '名称'
    const nameInput = document.createElement('input')
    nameInput.className = 'name-input'
    nameInput.type = 'text'
    nameInput.value = originalDisplay
    nameInput.placeholder = '工作区名称'
    nameInput.maxLength = 80
    nameInput.setAttribute('aria-label', '工作区名称')
    nameInput.dataset.workspaceId = row.workspaceId
    nameInput.dataset.originalName = originalName
    nameInput.dataset.originalDisplay = originalDisplay
    nameRow.appendChild(nameLabel)
    nameRow.appendChild(nameInput)

    const pathRow = document.createElement('div')
    pathRow.className = 'path-row'
    const path = document.createElement('div')
    path.className = 'path'
    path.dataset.workspaceId = row.workspaceId
    path.textContent = row.workspacePath || ''
    path.title = row.workspacePath || ''
    const pick = document.createElement('button')
    pick.type = 'button'
    pick.className = 'pick'
    pick.textContent = '选择…'
    pick.addEventListener('click', () => {
      setError('')
      pick.disabled = true
      api.pick(path.textContent || '').then(selected => {
        pick.disabled = false
        if (selected) {
          path.textContent = selected
          path.title = selected
        }
      }).catch(error => {
        pick.disabled = false
        setError(`选择目录失败：${error instanceof Error ? error.message : String(error)}`)
      })
    })

    pathRow.appendChild(path)
    pathRow.appendChild(pick)
    box.appendChild(nameRow)
    box.appendChild(pathRow)
    list.appendChild(box)
  }
}

function collect(): WorkspaceAddressItem[] {
  const list = element<HTMLElement>('list')
  return Array.from(list.querySelectorAll<HTMLElement>('.row')).map(box => {
    const input = box.querySelector<HTMLInputElement>('.name-input')
    const originalName = input?.dataset.originalName ?? ''
    const originalDisplay = input?.dataset.originalDisplay ?? ''
    const typed = input?.value.trim() ?? ''
    // 未改动时提交原始标题（默认工作区仍为 default-workspace），改动后提交新名称。
    const name = typed === '' ? '' : (typed === originalDisplay ? originalName : typed)
    return {
      workspaceId: input?.dataset.workspaceId ?? '',
      workspacePath: box.querySelector<HTMLElement>('.path')?.textContent?.trim() ?? '',
      name,
    }
  })
}

window.addEventListener('DOMContentLoaded', () => {
  const save = element<HTMLButtonElement>('save')
  const cancel = element<HTMLButtonElement>('cancel')
  api.load().then(render).catch(error => setError(`加载工作区失败：${error instanceof Error ? error.message : String(error)}`))
  save.addEventListener('click', () => {
    if (save.disabled) return
    setError('')
    const rows = collect()
    if (rows.some(row => row.name.trim() === '')) {
      setError('工作区名称不能为空')
      return
    }
    setSaving(save, cancel, true)
    api.save(rows).then(result => {
      if (result?.ok) {
        save.textContent = '设置成功'
        setSuccess('设置成功')
        setTimeout(() => { void api.close() }, 900)
        return
      }
      setSaving(save, cancel, false)
      setError(result?.error || '保存失败')
    }).catch(error => {
      setSaving(save, cancel, false)
      setError(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    })
  })
  cancel.addEventListener('click', () => api.close())
  element<HTMLButtonElement>('close').addEventListener('click', () => api.close())
})
