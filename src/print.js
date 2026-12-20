// The print view for "Download → PDF": the page sends dala's print HTML
// here; it is shown (styles allowed, no scripts) and the print dialog opens.
// It's its own page so the book's styles don't need the main page to allow
// inline styles.
addEventListener("message", (event) => {
	if (event.origin !== location.origin || event.source !== parent || typeof event.data?.print !== "string") {
		return;
	}
	const doc = new DOMParser().parseFromString(event.data.print, "text/html");
	document.documentElement.replaceWith(document.adoptNode(doc.documentElement));
	const images = [...document.images].filter((img) => !img.complete);
	Promise.all(images.map((img) => new Promise((ok) => { img.onload = img.onerror = ok; }))).then(() => {
		parent.postMessage({ printing: true }, location.origin);
		addEventListener("afterprint", () => parent.postMessage({ printed: true }, location.origin), { once: true });
		print();
	});
});
