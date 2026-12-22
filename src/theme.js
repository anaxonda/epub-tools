// Light or dark, before anything is drawn: the choice in Settings, else the
// system's. Its own small script, so the page never flashes the other one.
(() => {
	const KEY = "epub-tools:theme";
	const light = matchMedia("(prefers-color-scheme: light)");
	const choice = () => {
		try {
			const kept = localStorage.getItem(KEY);
			return kept === "light" || kept === "dark" ? kept : "system";
		} catch {
			return "system";
		}
	};
	const apply = () => {
		const picked = choice();
		const theme = picked === "system" ? (light.matches ? "light" : "dark") : picked;
		document.documentElement.dataset.theme = theme;
		document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f7f5f1" : "#131518");
	};
	window.siteTheme = {
		choice,
		choose(value) {
			try {
				if (value === "system") localStorage.removeItem(KEY);
				else localStorage.setItem(KEY, value);
			} catch {}
			apply();
		},
	};
	light.addEventListener("change", apply);
	// chosen in another tab
	addEventListener("storage", (event) => {
		if (event.key === KEY || event.key === null) apply();
	});
	apply();
})();
