// A recorded Hacker News item (the shape of hn.algolia.com/api/v1/items),
// whose linked article blocks web pages.
export const ITEM = 41000001;
export const ARTICLE = "https://blocked.example.com/2026/a-long-essay";
const comment = (id, author, text, children = []) => ({
	id, author, text, children, type: "comment", created_at: "2026-12-01T10:00:00.000Z", created_at_i: 1795000000, parent_id: ITEM, story_id: ITEM, points: null, title: null, url: null, options: [],
});
export const item = {
	id: ITEM,
	created_at: "2026-12-01T09:00:00.000Z",
	created_at_i: 1794996400,
	type: "story",
	author: "someone",
	title: "A long essay about small tools",
	url: ARTICLE,
	text: null,
	points: 321,
	parent_id: null,
	story_id: ITEM,
	options: [],
	children: [
		comment(41000002, "alice", "<p>Small tools that do one thing well are easier to trust.</p>", [
			comment(41000003, "bob", "<p>And easier to replace when something better comes along.</p>"),
		]),
		comment(41000004, "carol", "<p>The pipe format matters more than the tools themselves.</p>"),
	],
};
