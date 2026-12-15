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
			this.updateDom(this.config.animationSpeed);
		} else if (notification === "BRACKET_ERROR" && !payload.hasCached) {
			this.error = payload.message;
			this.updateDom(this.config.animationSpeed);
		}
	},

	// Class names are built here rather than in the template: the pre-commit
	// formatter strips the whitespace between nunjucks tags inside attributes.
	teamView (team, playIn) {
		const classes = ["mm-logo"];
		if (playIn) classes.push("mm-logo-playin");
		if (this.config.highlightTeams.includes(team.name) || this.config.highlightTeams.includes(team.school)) classes.push("mm-highlight");
		if (this.losses[team.name]) classes.push("mm-lost-today");
		return { name: team.name, abbreviation: team.abbreviation, logo: team.logo, classes: classes.join(" ") };
	},

	sideView (slot) {
		const playIn = slot.teams.length > 1;
		return {
			seed: slot.seed,
			playIn,
			label: playIn ? "" : slot.teams[0]?.abbreviation || "",
			teams: slot.teams.map((t) => this.teamView(t, playIn))
		};
	},

	getTemplateData () {
		if (!this.bracket) {
			return { loaded: false, error: this.error };
		}
		const regions = this.bracket.regions.map((region) => {
			const matchups = [];
			for (let i = 0; i < region.slots.length; i += 2) {
				matchups.push({ top: this.sideView(region.slots[i]), bottom: this.sideView(region.slots[i + 1]) });
			}
			const oneSeed = region.slots[0].teams[0];
			return { title: oneSeed ? `${oneSeed.name} Region` : "Region", matchups };
		});
		return {
			loaded: true,
			regions,
			meta: [
				"Bracket Matrix consensus",
				this.bracket.updated && `updated ${this.bracket.updated}`,
				this.bracket.bracketCount && `${this.bracket.bracketCount} brackets`
			].filter(Boolean).join(" · ")
		};
	}
});
