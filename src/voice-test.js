// The voice test: which voices this device has, whether reading a sentence at
// a time works, pausing, and what happens when the screen locks.
const $ = (id) => document.getElementById(id);
const synth = window.speechSynthesis;
const SAY = {
	en: "In a castle of Westphalia lived a youth, whom nature had endowed with the most gentle manners.",
	fr: "Il y avait en Vestphalie un jeune garçon à qui la nature avait donné les mœurs les plus douces.",
	es: "En un lugar de la Mancha, de cuyo nombre no quiero acordarme, vivía un hidalgo.",
};
const PASSAGE = [
	["fr", "Sa physionomie annonçait son âme."],
	["en", "His countenance was a true picture of his soul."],
	["fr", "Il avait le jugement assez droit, avec l’esprit le plus simple."],
	["en", "He combined a true judgment with simplicity of spirit."],
	["fr", "C’est, je crois, pour cette raison qu’on le nommait Candide."],
	["en", "Which was the reason, I apprehend, of his being called Candide."],
];
const result = { voices: "", listen: {}, passage: "not tried", pause: "not tried", locked: "not tried" };
const languageOf = (voice) => voice.lang.replace("_", "-").toLowerCase().split("-")[0];

function report() {
	const listened = Object.entries(result.listen).map(([k, v]) => `${k}: ${v}`).join("; ") || "not tried";
	$("report").textContent = [
		`Browser: ${navigator.userAgent}`,
		`Voices: ${result.voices}`,
		`Listen: ${listened}`,
		`Bilingual passage: ${result.passage}`,
		`Pause and play: ${result.pause}`,
		`Screen locked: ${result.locked}`,
		`Sound: ${$("ears").value}`,
	].join("\n");
}

function fill() {
	const voices = synth.getVoices();
	const languages = new Set(voices.map(languageOf));
	const here = voices.filter((v) => v.localService).length;
	result.voices = voices.length ? `${voices.length} (${here} through the device, ${voices.length - here} online), ${languages.size} language${languages.size === 1 ? "" : "s"}` : "none";
	$("found").textContent = voices.length ? `${result.voices}.` : "No voices found so far. If you've just chosen a speech engine in the device's settings, close the browser fully and open it again.";
	for (const code of Object.keys(SAY)) {
		const select = $(`voice-${code}`);
		const kept = select.value;
		const own = voices.filter((v) => languageOf(v) === code);
		select.replaceChildren(...own.map((v) => new Option(`${v.name} (${v.lang}${v.localService ? "" : ", online"})`, v.voiceURI)));
		if (own.some((v) => v.voiceURI === kept)) select.value = kept;
		if (!own.length) select.append(new Option("None found", ""));
		select.disabled = !own.length;
		document.querySelector(`[data-say="${code}"]`).disabled = !own.length;
	}
	report();
}

let speaking; // kept, or some browsers drop its events
/** Says one text; resolves with how it went. */
function say(text, code) {
	return new Promise((done) => {
		const u = new SpeechSynthesisUtterance(text);
		const voice = synth.getVoices().find((v) => v.voiceURI === $(`voice-${code}`).value);
		if (voice) u.voice = voice;
		u.lang = voice?.lang.replace("_", "-") ?? code;
		u.rate = Number($("rate").value);
		const asked = performance.now();
		let began = 0;
		let words = 0;
		const late = setTimeout(() => {
			if (!began) end("nothing after 8 s");
		}, 8000);
		const end = (how) => {
			clearTimeout(late);
			const now = performance.now();
			done({ how, wait: Math.round((began || now) - asked), took: began ? Math.round(now - began) : 0, words });
		};
		u.onstart = () => { began = performance.now(); };
		u.onboundary = () => { words++; };
		u.onend = () => end("ok");
		u.onerror = (e) => end(e.error || "error");
		speaking = u;
		synth.speak(u);
	});
}

for (const button of document.querySelectorAll("[data-say]")) {
	button.addEventListener("click", async () => {
		stop();
		const code = button.dataset.say;
		const r = await say(SAY[code], code);
		if (r.how !== "canceled" && r.how !== "interrupted") {
			result.listen[code] = r.how === "ok" ? `ok, began after ${r.wait} ms, ${(r.took / 1000).toFixed(1)} s, ${r.words ? "word" : "no word"} positions` : r.how;
		}
		report();
	});
}

// the passage, a sentence at a time; pausing stops, and Play starts the sentence again
$("passage").append(...PASSAGE.map(([code, text]) => Object.assign(document.createElement("p"), { lang: code, textContent: text })));
let at = 0;
let run = 0;
let paused = false;
function stop() {
	run++;
	synth.cancel();
	$("play").textContent = "Play";
	$("lock").textContent = "Start counting";
}
async function play() {
	const mine = ++run;
	$("play").textContent = "Pause";
	while (at < PASSAGE.length) {
		const lines = [...$("passage").children];
		lines.forEach((p, i) => p.classList.toggle("now", i === at));
		const r = await say(PASSAGE[at][1], PASSAGE[at][0]);
		if (mine !== run) return;
		if (r.how !== "ok") {
			result.passage = `sentence ${at + 1}: ${r.how}`;
			break;
		}
		if (paused) {
			paused = false;
			result.pause = "ok, it carried on";
		}
		at++;
		result.passage = `${at === PASSAGE.length ? "ok, read to the end" : `${at} of ${PASSAGE.length} sentences`}${$("voice-fr").value ? "" : ", without a French voice"}`;
		report();
	}
	at = 0;
	for (const p of $("passage").children) p.classList.remove("now");
	$("play").textContent = "Play";
	report();
}
$("play").addEventListener("click", () => {
	if ($("play").textContent === "Pause") {
		paused = true;
		result.pause = "paused, not played again yet";
		stop();
		report();
	} else {
		synth.cancel();
		void play();
	}
});

// counting, to see what a locked screen does
let hiddenAt = 0;
let hiddenFor = 0;
let hiddenCount = 0;
document.addEventListener("visibilitychange", () => {
	if (document.hidden) hiddenAt = Date.now();
	else if (hiddenAt) {
		hiddenFor += Date.now() - hiddenAt;
		hiddenAt = 0;
	}
});
$("lock").addEventListener("click", async () => {
	if ($("lock").textContent === "Stop") {
		stop();
		return;
	}
	stop();
	const mine = ++run;
	hiddenFor = hiddenCount = hiddenAt = 0;
	$("lock").textContent = "Stop";
	for (let n = 1; n <= 60; n++) {
		const r = await say(`Number ${n}.`, "en");
		if (mine !== run) return;
		if (r.how === "ok" && document.hidden) hiddenCount++;
		const away = Math.round((hiddenFor + (hiddenAt ? Date.now() - hiddenAt : 0)) / 1000);
		result.locked = away ? `${hiddenCount} numbers read in ${away} s away${r.how === "ok" ? "" : `, then: ${r.how}`}` : "counted, but the page was never hidden";
		$("lock-result").textContent = `At number ${n}. ${away ? `While you were away for ${away} s it finished ${hiddenCount} numbers.` : ""}`;
		report();
		if (r.how !== "ok") break;
	}
	$("lock").textContent = "Start counting";
});

$("ears").addEventListener("change", report);
$("copy").addEventListener("click", async () => {
	try {
		await navigator.clipboard.writeText($("report").textContent);
		$("copied").textContent = "Copied.";
	} catch {
		getSelection().selectAllChildren($("report"));
		$("copied").textContent = "Selected: copy it from here.";
	}
});
addEventListener("pagehide", () => synth?.cancel());

if (!synth) {
	result.voices = "this browser has no read-aloud at all";
	$("found").textContent = "This browser can't read aloud.";
	for (const b of document.querySelectorAll("[data-say], #play, #lock")) b.disabled = true;
	report();
} else {
	fill();
	synth.addEventListener?.("voiceschanged", fill);
	// some browsers never say when their voices arrive
	for (const ms of [500, 2000, 5000]) setTimeout(() => synth.getVoices().length && $("voice-en").options.length < 2 && fill(), ms);
}
