// 在样式和应用加载前恢复主题；只改变界面配色，不接触魔方状态。
(() => {
  const root = document.documentElement;
  let theme = "dark";
  try {
    if (localStorage.getItem("cube-theme") === "light") theme = "light";
  } catch { /* 禁用存储时仍可切换。 */ }

  function apply() {
    root.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#f4f6fb" : "#070a12";
    document.querySelector('meta[name="color-scheme"]').content = theme;
  }
  apply();

  document.addEventListener("DOMContentLoaded", () => {
    const button = document.getElementById("theme-toggle");
    function label() {
      const next = theme === "dark" ? "浅色" : "深色";
      button.setAttribute("aria-label", `切换到${next}主题`);
      button.title = `切换到${next}主题`;
      button.querySelector(".theme-label").textContent = theme === "dark" ? "Light" : "Dark";
    }
    label();
    button.addEventListener("click", () => {
      theme = theme === "dark" ? "light" : "dark";
      apply();
      label();
      try { localStorage.setItem("cube-theme", theme); } catch { /* 本次选择仍然生效。 */ }
    });
    // 让原生按钮处理 Enter / Space，避免触发页面的魔方播放快捷键。
    button.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") event.stopPropagation();
    });
  });
})();
