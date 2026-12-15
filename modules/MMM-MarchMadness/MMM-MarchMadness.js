const MM_WIDTH = 430;
const MM_ROW = 16;
const MM_REGION_GAP = 14;
const MM_COLUMNS = [{ x: 0, w: 46 }, { x: 48, w: 30 }, { x: 80, w: 30 }, { x: 112, w: 30 }];
const MM_SIZES = { r64: 14, round: 16, f4: 20, final: 24, champ: 44 };

Module.register("MMM-MarchMadness", {
	defaults: {
		cbbdKey: null,
		ncaaApiUrl: null,
		highlightTeams: [],
		refreshInterval: 6 * 60 * 60 * 1000,
		resultsInterval: 5 * 60 * 1000,
		animationSpeed: 500
	},

	getStyles () {
		return [this.file("MMM-MarchMadness.css")];
	},

	getTemplate () {
		return "MMM-MarchMadness.njk";
	},

	start () {
		Log.info(`Starting module: ${this.name}`);
		this.bracket = null;
		this.losses = {};
		this.resultsDate = null;
		this.error = null;

		this.sendSocketNotification("INIT_BRACKET", { cbbdKey: this.config.cbbdKey, ncaaApiUrl: this.config.ncaaApiUrl });
		setInterval(() => this.sendSocketNotification("FETCH_BRACKET", {}), this.config.refreshInterval);
		setInterval(() => this.sendSocketNotification("FETCH_RESULTS", {}), this.config.resultsInterval);
	},

	socketNotificationReceived (notification, payload) {
		if (notification === "BRACKET_DATA") {
			this.bracket = payload;
			this.error = null;
			this.updateDom(this.config.animationSpeed);
		} else if (notification === "RESULTS_DATA") {
			this.losses = payload.losses || {};
			this.resultsDate = payload.date;
			this.updateDom(this.config.animationSpeed);
		} else if (notification === "BRACKET_ERROR" && !payload.hasCached) {
			this.error = payload.message;
			this.updateDom(this.config.animationSpeed);
		}
	},

	pickWinner (a, b) {
		if (!a) return b;
		if (!b) return a;
		return a.avgSeed <= b.avgSeed ? a : b;
	},

	makeNode (team, x, y, size, extra = {}) {
		const highlight = this.config.highlightTeams.includes(team.name) || this.config.highlightTeams.includes(team.school);
		const loss = extra.firstRound ? this.losses[team.name] : null;
		return {
			...extra,
			name: team.name,
			logo: team.logo,
			abbreviation: team.abbreviation,
			left: Math.round(x - size / 2),
			top: Math.round(y - size / 2),
			size,
			highlight,
			lostToday: !!loss,
			lossScore: loss ? loss.score : null
		};
	},

	// Builds absolutely positioned logo nodes and connector lines for the full
	// bracket: two regions stacked per side, Final Four and champion centered.
	layout () {
		const nodes = [];
		const lines = [];
		const regionHeight = 16 * MM_ROW;
		const height = 2 * regionHeight + MM_REGION_GAP;
		const sides = [{ regions: [0, 3], mirror: false }, { regions: [1, 2], mirror: true }];
		const xOf = (col, mirror) => (mirror ? MM_WIDTH - col.x - col.w : col.x);
		const sideChamps = [];

		for (const side of sides) {
			const regionChamps = [];
			side.regions.forEach((regionIndex, position) => {
				const region = this.bracket.regions[regionIndex];
				const top = position * (regionHeight + MM_REGION_GAP);
				const col0 = MM_COLUMNS[0];
				const x0 = xOf(col0, side.mirror);

				let current = region.slots.map((slot, i) => {
					const y = top + i * MM_ROW + MM_ROW / 2;
					const [a, b] = slot.teams;
					const winner = this.pickWinner(a, b);
					const seedX = side.mirror ? x0 + col0.w - 7 : x0 + 7;
					let node = null;
					if (b) {
						const logoA = side.mirror ? x0 + col0.w - 36 : x0 + 22;
						const logoB = side.mirror ? x0 + col0.w - 22 : x0 + 36;
						for (const [team, x] of [[a, logoA], [b, logoB]]) {
							const playInNode = this.makeNode(team, x, y, MM_SIZES.r64 - 2, { lost: team !== winner, firstRound: true });
							nodes.push(playInNode);
							if (team === winner) node = playInNode;
						}
					} else if (a) {
						node = this.makeNode(a, side.mirror ? x0 + col0.w - 22 : x0 + 22, y, MM_SIZES.r64, { firstRound: true });
						nodes.push(node);
					}
					nodes.push({ seedLabel: slot.seed, left: Math.round(seedX - 7), top: Math.round(y - MM_ROW / 2), size: MM_ROW });
					return { team: winner, y, node, inner: side.mirror ? x0 : x0 + col0.w };
				});

				for (let round = 1; round < MM_COLUMNS.length; round++) {
					const col = MM_COLUMNS[round];
					const x = xOf(col, side.mirror);
					const next = [];
					for (let i = 0; i < current.length; i += 2) {
						const [a, b] = [current[i], current[i + 1]];
						const y = (a.y + b.y) / 2;
						const winner = this.pickWinner(a.team, b.team);
						for (const child of [a, b]) {
							if (child.node) child.node.lost = child.team !== winner;
						}
						const center = x + col.w / 2;
						const node = winner ? this.makeNode(winner, center, y, MM_SIZES.round) : null;
						if (node) nodes.push(node);
						const joinX = side.mirror ? x + col.w - 4 : x + 4;
						const nodeEdge = center + (side.mirror ? 1 : -1) * (MM_SIZES.round / 2 + 1);
						lines.push(`M${a.inner} ${a.y}H${joinX}V${b.y}H${b.inner}M${joinX} ${y}H${nodeEdge}`);
						next.push({ team: winner, y, node, inner: side.mirror ? x : x + col.w });
					}
					current = next;
				}
				regionChamps.push(current[0]);
			});

			// Final Four: each side's two region champions meet in the middle.
			const f4x = side.mirror ? MM_WIDTH - 158 : 158;
			const f4 = regionChamps.map((champ) => {
				const node = champ.team ? this.makeNode(champ.team, f4x, champ.y, MM_SIZES.f4) : null;
				if (node) nodes.push(node);
				lines.push(`M${champ.inner} ${champ.y}H${f4x + (side.mirror ? 10 : -10)}`);
				return { ...champ, node, inner: f4x + (side.mirror ? -10 : 10) };
			});
			const winner = this.pickWinner(f4[0].team, f4[1].team);
			f4.forEach((c) => {
				if (c.node) c.node.lost = c.team !== winner;
			});
			const finalX = side.mirror ? MM_WIDTH - 186 : 186;
			const y = height / 2 + 34;
			const node = winner ? this.makeNode(winner, finalX, y, MM_SIZES.final) : null;
			if (node) nodes.push(node);
			lines.push(`M${f4[0].inner} ${f4[0].y}H${finalX}V${y - 13}M${f4[1].inner} ${f4[1].y}H${finalX}V${y + 13}`);
			sideChamps.push({ team: winner, node });
		}

		const champion = this.pickWinner(sideChamps[0].team, sideChamps[1].team);
		sideChamps.forEach((c) => {
			if (c.node) c.node.lost = c.team !== champion;
		});
		let championNode = null;
		if (champion) {
			championNode = this.makeNode(champion, MM_WIDTH / 2, height / 2 - 20, MM_SIZES.champ, { champion: true });
			nodes.push(championNode);
		}

		return { nodes, lines, height, champion: championNode };
	},

	getTemplateData () {
		if (!this.bracket) {
			return { loaded: false, error: this.error };
		}
		const { nodes, lines, height, champion } = this.layout();
		const lostTodayCount = Object.keys(this.losses).length;
		return {
			loaded: true,
			width: MM_WIDTH,
			height,
			nodes,
			lines,
			champion,
			updated: this.bracket.updated,
			bracketCount: this.bracket.bracketCount,
			lostTodayCount
		};
	}
});
