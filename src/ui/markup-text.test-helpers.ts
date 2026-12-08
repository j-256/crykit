import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'

function textContent(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(textContent).join('') : ''
}

export function markupText(markup: string): string {
  return textContent(parseFragment(markup))
}
