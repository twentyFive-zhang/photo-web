type ScrollTarget = { style: { overflow: string } };

/** 锁住页面滚动，返回严格恢复进入前原值的清理函数。 */
export function lockPageScroll(
  html: ScrollTarget,
  body: ScrollTarget,
): () => void {
  const htmlOverflow = html.style.overflow;
  const bodyOverflow = body.style.overflow;
  html.style.overflow = "hidden";
  body.style.overflow = "hidden";
  return () => {
    html.style.overflow = htmlOverflow;
    body.style.overflow = bodyOverflow;
  };
}
