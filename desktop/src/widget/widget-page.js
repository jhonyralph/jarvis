(function () {
  const orb = document.getElementById("orb"), label = document.getElementById("label"), bridge = window.jarvisWidget
  bridge.onState((s) => {
    document.documentElement.lang = s.lang; document.body.dataset.state = s.state
    label.textContent = s.label; orb.title = s.hint; orb.setAttribute("aria-label", s.hint)
  })
  orb.addEventListener("click", () => bridge.toggle())
  addEventListener("contextmenu", (e) => { e.preventDefault(); bridge.open() })
})()
