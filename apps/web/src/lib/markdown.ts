interface HastNode {
  type: string
  value?: string
  children?: HastNode[]
}

const COMMENT = /^\s*<!--[\s\S]*?-->\s*$/

function dropComments(node: HastNode): void {
  if (!node.children) return
  node.children = node.children.filter((child) => !(child.type === 'comment' || (child.type === 'raw' && COMMENT.test(child.value ?? ''))))
  for (const child of node.children) dropComments(child)
}

/**
 * Rehype plugin: leave out HTML comments, which GitHub does not show either
 * (the report ends with an invisible `<!-- corrector-agent … -->` marker).
 * Other raw HTML is still shown as text.
 */
export function rehypeDropComments() {
  return (tree: HastNode) => dropComments(tree)
}
