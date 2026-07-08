// lib/common: 상용 언어 ~40종만 등록 — 전체 빌드(190개 문법, minified 약 850KB)를
// 통째로 채팅 청크에 싣던 것을 대체. highlightAuto도 등록된 언어 안에서 동작한다.
import hljs from 'highlight.js/lib/common'
import 'highlight.js/styles/github-dark.css'
import { memo, useMemo, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

// 채팅 결과(마크다운)를 깔끔하게 렌더링 — 코드블록은 하이라이트+복사+접기,
// 이미지(로컬 차트 PNG 포함)는 인라인 표시 + 클릭 시 라이트박스 확대.

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// 로컬 파일 경로(C:\..., /abs, ..\rel)는 백엔드 파일 서빙으로 우회, http/data는 그대로
function toServeUrl(src: string): string {
  if (/^(https?:|data:|blob:)/i.test(src)) return src
  if (src.startsWith('/api/')) return src
  return `/api/system/file?path=${encodeURIComponent(src)}`
}

const COLLAPSE_LINES = 18  // 이 줄 수를 넘는 코드블록은 기본 접힘

function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const lines = code.split('\n').length
  const [collapsed, setCollapsed] = useState(lines > COLLAPSE_LINES)
  const [copied, setCopied] = useState(false)

  const html = useMemo(() => {
    try {
      if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang }).value
      return hljs.highlightAuto(code).value
    } catch {
      return escapeHtml(code)
    }
  }, [code, lang])

  const copy = () => {
    navigator.clipboard.writeText(code).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 1200) },
      () => {},
    )
  }

  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || 'code'}</span>
        <span style={{ flex: 1 }} />
        {lines > COLLAPSE_LINES && (
          <button className="md-code-btn" onClick={() => setCollapsed((c) => !c)}>
            {collapsed ? `▼ 전체 보기 (${lines}줄)` : '▲ 접기'}
          </button>
        )}
        <button className="md-code-btn" onClick={copy}>{copied ? '✓ 복사됨' : '⧉ 복사'}</button>
      </div>
      <pre className={`md-code-pre${collapsed ? ' collapsed' : ''}`}>
        <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
      {collapsed && <div className="md-code-fade" onClick={() => setCollapsed(false)} />}
    </div>
  )
}

// memo: MissionControl은 입력 keystroke·WS 스트림(초당 수회)마다 전체 리렌더되는데,
// 그때마다 수십 KB 마크다운을 재파싱하지 않도록 source 불변 시 렌더를 스킵한다.
function MarkdownView({ source }: { source: string }) {
  const [lightbox, setLightbox] = useState<string | null>(null)

  return (
    <div className="md-body">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children, ...props }) {
            const text = String(children ?? '')
            const match = /language-(\w+)/.exec(className || '')
            const isBlock = !!match || text.includes('\n')
            if (!isBlock) {
              return <code className="md-inline-code" {...props}>{children}</code>
            }
            return <CodeBlock code={text.replace(/\n$/, '')} lang={match?.[1]} />
          },
          // pre는 CodeBlock이 자체 래핑하므로 통과 (이중 pre 방지)
          pre({ children }) { return <>{children}</> },
          img({ src, alt }) {
            const url = toServeUrl(String(src ?? ''))
            return (
              <img
                className="md-img" src={url} alt={alt ?? ''} loading="lazy"
                onClick={() => setLightbox(url)}
                title="클릭하여 확대"
              />
            )
          },
          a({ href, children }) {
            return <a href={href} target="_blank" rel="noreferrer">{children}</a>
          },
          table({ children }) {
            return <div className="md-table-wrap"><table>{children}</table></div>
          },
        }}
      >
        {source}
      </Markdown>

      {lightbox && (
        <div className="md-lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="" />
          <button className="md-lightbox-close" onClick={() => setLightbox(null)}>✕</button>
        </div>
      )}
    </div>
  )
}

export default memo(MarkdownView)
