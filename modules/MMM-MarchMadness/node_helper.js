const fs = require("fs");
const path = require("path");
const NodeHelper = require("node_helper");
const Log = require("logger");

const MATRIX_URL = "https://www.bracketmatrix.com/";
const NCAA_API_PUBLIC_BASE = "https://ncaa-api.henrygd.me";
const CBBD_TEAMS_URL = "https://api.collegebasketballdata.com/teams";
const CACHE_DIR = path.join(__dirname, "cache");
const LOGO_CACHE_DIR = path.join(CACHE_DIR, "logos");
const BRACKET_CACHE_FILE = path.join(CACHE_DIR, "bracket.json");
const TEAMS_CACHE_FILE = path.join(CACHE_DIR, "teams.json");
const TEAMS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// Standard NCAA region order: 1v16, 8v9, 5v12, 4v13, 6v11, 3v14, 7v10, 2v15.
const BRACKET_SEED_ORDER = [1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15];

// Bracket Matrix school names that don't match CBBD's.
const NAME_ALIASES = {
	"Mississippi": "Ole Miss",
	"Miami (FLA.)": "Miami",
	"Miami (FL)": "Miami",
	"Miami (Ohio)": "Miami (OH)",
	"Connecticut": "UConn",
	"St. Mary's (CA)": "Saint Mary's",
	"North Carolina State": "NC State",
	"NC-Wilmington": "UNC Wilmington",
	"McNeese State": "McNeese",
	"Tennessee-Martin": "UT Martin",
	"Massachusetts-Lowell": "UMass Lowell",
	"Massachusetts": "UMass",
	"Illinois-Chicago": "UIC",
	"Texas-Arlington": "UT Arlington",
	"Florida International": "FIU",
	"Southern California": "USC",
	"Central Florida": "UCF",
	"Virginia Commonwealth": "VCU",
	"Brigham Young": "BYU",
	"Louisiana State": "LSU",
	"Southern Methodist": "SMU",
	"Texas Christian": "TCU",
	"Nevada-Las Vegas": "UNLV",
	"Alabama-Birmingham": "UAB",
	"Texas-El Paso": "UTEP",
	"Texas-San Antonio": "UTSA",
	"Long Island": "Long Island University",
	"Cal State-Fullerton": "Cal State Fullerton",
	"Cal State-Northridge": "CSU Northridge",
	"Cal State-Bakersfield": "CSU Bakersfield",
	"Arkansas-Little Rock": "Little Rock",
	"Wisconsin-Milwaukee": "Milwaukee",
	"Wisconsin-Green Bay": "Green Bay",
	"Purdue-Fort Wayne": "Purdue Fort Wayne",
	"Southeast Missouri State": "Southeast Missouri State",
	"Loyola (IL)": "Loyola Chicago",
	"Loyola-Chicago": "Loyola Chicago",
	"Saint Joseph's": "Saint Joseph's",
	"St. Joseph's": "Saint Joseph's",
	"St. Peter's": "Saint Peter's",
	"St. Louis": "Saint Louis",
	"Mount St. Mary's": "Mount St. Mary's"
};

// Iowa's primary logo is black and vanishes against the mirror's background.
const LOGO_PATH_OVERRIDES = {
	Iowa: "/i/teamlogos/ncaa/500-dark/2294.png"
};

const decodeEntities = (s) => s
	.replace(/&nbsp;/g, " ")
	.replace(/&amp;/g, "&")
	.replace(/&#39;|&apos;/g, "'")
	.replace(/&quot;/g, "\"")
	.replace(/&lt;/g, "<")
	.replace(/&gt;/g, ">");

const normalizeName = (s) => s
	.toLowerCase()
	.replace(/\s*\([a-z]{2}\)$/, "")
	.replace(/\bst\.?$/, "state")
	.replace(/^st\.? /, "saint ")
	.replace(/[^a-z0-9]/g, "");

const cellText = (html) => decodeEntities(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

module.exports = NodeHelper.create({
	start () {
		this.config = null;
		this.bracket = this.readJson(BRACKET_CACHE_FILE);
		this.fetching = null;
	},

	socketNotificationReceived (notification, payload) {
		if (notification === "INIT_BRACKET") {
			this.config = payload;
			if (this.bracket) {
				this.sendSocketNotification("BRACKET_DATA", this.bracket);
			}
			this.refresh().then(() => this.refreshResults());
		} else if (notification === "FETCH_BRACKET") {
			this.refresh();
		} else if (notification === "FETCH_RESULTS") {
			this.refreshResults();
		}
	},

	readJson (file) {
		try {
			return JSON.parse(fs.readFileSync(file, "utf8"));
		} catch {
			return null;
		}
	},

	writeJson (file, data) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(data));
	},

	refresh () {
		if (!this.fetching) {
			this.fetching = this.buildBracket()
				.then((bracket) => {
					this.bracket = bracket;
					this.writeJson(BRACKET_CACHE_FILE, bracket);
					this.sendSocketNotification("BRACKET_DATA", bracket);
				})
				.catch((error) => {
					Log.error(`${this.name}: Failed to build bracket: ${error.message}`);
					this.sendSocketNotification("BRACKET_ERROR", { message: error.message, hasCached: !!this.bracket });
				})
				.finally(() => {
					this.fetching = null;
				});
		}
		return this.fetching;
	},

	async buildBracket () {
		const response = await fetch(MATRIX_URL, { headers: { "User-Agent": USER_AGENT } });
		if (!response.ok) {
			throw new Error(`Bracket Matrix HTTP ${response.status}`);
		}
		const html = Buffer.from(await response.arrayBuffer()).toString("latin1");
		const { teams, updated, bracketCount } = this.parseMatrix(html);

		const lookup = await this.getTeamsLookup().catch((error) => {
			Log.warn(`${this.name}: No team lookup, logos unavailable: ${error.message}`);
			return new Map();
		});
		await Promise.all(teams.map(async (team) => {
			const info = this.findTeam(lookup, team.name);
			team.sourceId = info?.sourceId || null;
			team.school = info?.school || team.name;
			team.abbreviation = info?.abbreviation || team.name.slice(0, 4).toUpperCase();
			team.logo = info ? await this.cacheLogo(team.name, info.sourceId) : "";
		}));

		return {
			updated,
			bracketCount,
			fetchedAt: Date.now(),
			regions: this.seedRegions(teams)
		};
	},

	parseMatrix (html) {
		const rows = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
		const teams = [];
		let updated = null;
		let bracketCount = null;

		for (const row of rows) {
			const cells = (row.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || []).map(cellText);
			if (cells.length < 5) continue;

			if (!updated) {
				const match = cells.find((c) => (/^Updated /).test(c));
				if (match) updated = match.replace(/^Updated /, "");
			}
			if (cells[2] === "# of Brackets" && bracketCount === null) {
				bracketCount = cells.slice(4).filter((c) => c).length;
			}
			if (cells[1] === "OTHER AT-LARGES") break;

			const seed = parseInt(cells[0], 10);
			const avgSeed = parseFloat(cells[3]);
			if (seed >= 1 && seed <= 16 && cells[1] && !Number.isNaN(avgSeed)) {
				teams.push({ name: cells[1], conference: cells[2], seed, avgSeed, appearances: parseInt(cells[4], 10) || 0 });
			}
		}

		if (teams.length < 64) {
			throw new Error(`Only parsed ${teams.length} seeded teams from Bracket Matrix`);
		}
		return { teams, updated, bracketCount };
	},

	// Places teams with a plain S-curve: each seed line is ordered by average
	// seed and snaked across the four regions, so the best 1 seed gets the
	// worst 2 seed. Lines with more than four teams send their lowest-ranked
	// teams into play-in games for the remaining slots.
	seedRegions (teams) {
		const regions = [0, 1, 2, 3].map(() => ({ slots: {} }));

		for (let seed = 1; seed <= 16; seed++) {
			const line = teams.filter((t) => t.seed === seed).sort((a, b) => a.avgSeed - b.avgSeed);
			const extra = Math.max(0, line.length - 4);
			const direct = line.slice(0, 4 - extra).map((t) => [t]);
			const playIn = line.slice(4 - extra);
			const pairs = [];
			for (let i = 0; i < extra; i++) {
				pairs.push([playIn[i], playIn[playIn.length - 1 - i]]);
			}
			const entries = [...direct, ...pairs];
			const order = seed % 2 === 1 ? [0, 1, 2, 3] : [3, 2, 1, 0];
			entries.slice(0, 4).forEach((entry, i) => {
				regions[order[i]].slots[seed] = entry;
			});
		}

		return regions.map((region) => ({
			slots: BRACKET_SEED_ORDER.map((seed) => ({ seed, teams: region.slots[seed] || [] }))
		}));
	},

	// Today's finals from the NCAA scoreboard, reduced to the bracket teams
	// that lost them.
	async refreshResults () {
		if (!this.bracket) return;
		const now = new Date();
		const date = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}`;
		const base = (this.config?.ncaaApiUrl || NCAA_API_PUBLIC_BASE).replace(/\/+$/, "");
		try {
			const response = await fetch(`${base}/scoreboard/basketball-men/d1/${date}/all-conf`);
			if (!response.ok) throw new Error(`ncaa-api HTTP ${response.status}`);
			const data = await response.json();
			const lookup = await this.getTeamsLookup().catch(() => new Map());

			const bracketTeams = this.bracket.regions.flatMap((r) => r.slots.flatMap((s) => s.teams));
			const bySourceId = new Map(bracketTeams.filter((t) => t.sourceId).map((t) => [t.sourceId, t]));
			const byName = new Map();
			for (const t of bracketTeams) {
				for (const n of [t.name, t.school, NAME_ALIASES[t.name]]) {
					if (n) byName.set(normalizeName(n), t);
				}
			}
			const resolve = (ncaaName) => {
				const info = this.findTeam(lookup, ncaaName) || this.findTeam(lookup, ncaaName.replace(/\s*\([A-Z]{2}\)$/, ""));
				return (info && bySourceId.get(info.sourceId)) || byName.get(normalizeName(ncaaName)) || null;
			};

			const losses = {};
			for (const { game } of data.games || []) {
				if (game.gameState !== "final") continue;
				for (const [side, other] of [[game.home, game.away], [game.away, game.home]]) {
					if (side.winner || !other.winner) continue;
					const team = resolve(side.names?.short || "");
					if (team) {
						losses[team.name] = { score: `${side.score}-${other.score}`, opponent: other.names?.short || "" };
					}
				}
			}
			this.sendSocketNotification("RESULTS_DATA", { date, losses });
		} catch (error) {
			Log.warn(`${this.name}: Failed to fetch today's results: ${error.message}`);
		}
	},

	findTeam (lookup, name) {
		const candidates = [
			NAME_ALIASES[name],
			name,
			name.replace(/^St\. /, "Saint "),
			name.replace(/ State$/, " St"),
			name.replace(/-/g, " ")
		].filter(Boolean);
		for (const candidate of candidates) {
			if (lookup.has(candidate)) return lookup.get(candidate);
		}
		return null;
	},

	async getTeamsLookup () {
		const onDisk = this.readJson(TEAMS_CACHE_FILE);
		const toMap = (data) => new Map(data.entries);
		if (onDisk && Date.now() - onDisk.fetchedAt < TEAMS_TTL_MS) {
			return toMap(onDisk);
		}
		if (!this.config?.cbbdKey) {
			if (onDisk) return toMap(onDisk);
			throw new Error("No cbbdKey configured");
		}

		let teams;
		try {
			const response = await fetch(CBBD_TEAMS_URL, { headers: { Authorization: `Bearer ${this.config.cbbdKey}` } });
			if (!response.ok) throw new Error(`CBBD HTTP ${response.status}`);
			teams = await response.json();
		} catch (error) {
			if (onDisk) {
				Log.warn(`${this.name}: Using stale teams lookup: ${error.message}`);
				return toMap(onDisk);
			}
			throw error;
		}

		const entries = [];
		for (const t of teams) {
			if (!t.sourceId) continue;
			const entry = { school: t.school, abbreviation: t.abbreviation || t.school, sourceId: t.sourceId };
			for (const key of new Set([t.school, t.displayName, t.shortDisplayName])) {
				if (key) entries.push([key, entry]);
			}
		}
		// Real D1 schools come first in CBBD's list; keep the first match per name.
		const seen = new Set();
		const unique = entries.filter(([key]) => !seen.has(key) && seen.add(key));
		this.writeJson(TEAMS_CACHE_FILE, { fetchedAt: Date.now(), entries: unique });
		return new Map(unique);
	},

	async cacheLogo (name, sourceId) {
		const filename = `${sourceId}.png`;
		const filePath = path.join(LOGO_CACHE_DIR, filename);
		const publicUrl = `modules/MMM-MarchMadness/cache/logos/${filename}`;
		if (fs.existsSync(filePath)) return publicUrl;

		const imgPath = LOGO_PATH_OVERRIDES[name] || `/i/teamlogos/ncaa/500/${sourceId}.png`;
		const url = `https://a.espncdn.com/combiner/i?img=${imgPath}&w=64&h=64`;
		try {
			const response = await fetch(url);
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			fs.mkdirSync(LOGO_CACHE_DIR, { recursive: true });
			fs.writeFileSync(filePath, Buffer.from(await response.arrayBuffer()));
			return publicUrl;
		} catch (error) {
			Log.warn(`${this.name}: Failed to cache logo for ${name}: ${error.message}`);
			return "";
		}
	}
});
