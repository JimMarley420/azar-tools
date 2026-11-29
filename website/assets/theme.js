(() => {
  const root = document.documentElement;
  const key = "azar-remote-site-theme";
  try {
    if (localStorage.getItem(key) === "light") root.dataset.theme = "light";
  } catch {
    // Browser storage may be unavailable in private browsing.
  }

  document.addEventListener("DOMContentLoaded", () => {
    const architecture = document.querySelector("[data-windows-architecture]");
    if (architecture) {
      const packages = document.querySelectorAll("[data-windows-package]");
      const showSelection = () => {
        for (const item of packages) item.hidden = item.dataset.windowsPackage !== architecture.value;
      };
      architecture.addEventListener("change", showSelection);
      showSelection();
      architecture.hidden = false;
    }
    const button = document.querySelector(".theme-toggle");
    function updateLabel() {
      const label = root.dataset.theme === "light" ? button.dataset.dark : button.dataset.light;
      button.setAttribute("aria-label", label);
      button.title = label;
    }
    updateLabel();
    button.hidden = false;
    button.addEventListener("click", () => {
      root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
      updateLabel();
      try {
        localStorage.setItem(key, root.dataset.theme);
      } catch {
        // The selection still applies to the current page.
      }
    });
  });
})();
