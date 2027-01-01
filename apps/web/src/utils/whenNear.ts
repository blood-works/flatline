// Preload once, then let useAnimation own visibility and clock updates.
export function whenNear(target: Element, start: () => void, rootMargin = "160px") {
  let active = true;
  function stop() {
    active = false;
    observer.disconnect();
  }
  const observer = new IntersectionObserver((entries) => {
    if (!active || !entries.at(-1)?.isIntersecting) return;
    stop();
    start();
  }, { rootMargin });
  observer.observe(target);
  return stop;
}
