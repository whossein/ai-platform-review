const parserOpts = {
  headerPattern: /^(\w+)(?:\((.*)\))?!?: (.*)$/,
  breakingHeaderPattern: /^(\w+)(?:\((.*)\))?!: (.*)$/,
};

export default {
  branches: ["main"],
  plugins: [
    ["@semantic-release/commit-analyzer", {
      parserOpts,
      releaseRules: [
        { breaking: true, release: "major" },
        { type: "feat", release: "minor" },
        { type: "*", release: "patch" },
      ],
    }],
    ["@semantic-release/release-notes-generator", { parserOpts }],
    "@semantic-release/github",
  ],
};
