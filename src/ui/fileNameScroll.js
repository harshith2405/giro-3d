export function setScrollableFileName(row, viewport, name) {
  const text = document.createElement("span");
  text.textContent = name;
  viewport.classList.add("file-name-viewport");
  viewport.title = name;
  viewport.replaceChildren(text);

  let animation;
  const reveal = () => {
    if (animation || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const overflow = viewport.scrollWidth - viewport.clientWidth;
    if (overflow <= 1) return;

    viewport.classList.add("file-name-scrolling");
    animation = text.animate([
      { transform: "translateX(0)" },
      { transform: `translateX(-${overflow}px)` }
    ], { delay: 300, duration: Math.max(700, overflow * 23), fill: "forwards" });
  };
  const reset = () => {
    animation?.cancel();
    animation = undefined;
    viewport.classList.remove("file-name-scrolling");
  };

  row.addEventListener("pointerenter", reveal);
  row.addEventListener("pointerleave", reset);
  row.addEventListener("focusin", reveal);
  row.addEventListener("focusout", event => {
    if (!row.contains(event.relatedTarget)) reset();
  });
}
