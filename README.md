# Terminal Playground

**Learn Linux and Docker commands through a browser-based interactive environment—no local setup required.**

## 🚀 The Problem This Solves

Learning command-line tools presents a steep barrier for beginners:

- ⚠️ Complex local environment setup
- ⚠️ Risk of system misconfiguration
- ⚠️ Lack of structured learning paths
- ⚠️ No safe space for experimentation

This project eliminates those friction points by providing:  
✔️ Realistic terminal emulation in the browser  
✔️ Pre-configured Linux/Docker environments  
✔️ Guided lessons with immediate feedback  
✔️ Zero-risk experimentation sandbox

## ✨ Key Features

- **📟 Interactive Terminals**  
  Fully functional Linux shell and Docker CLI simulator

- **📚 Progressive Learning**  
  Curriculum from `ls` to `docker compose`

- **🆘 Contextual Help**  
  Built-in command explanations and examples

- **🛡️ Safe Environment**  
  Execute `rm -rf` without fear

## 🛠️ Technology Stack

| Component        | Implementation      |
| ---------------- | ------------------- |
| Frontend         | React + TypeScript  |
| State Management | Zustand             |
| UI Components    | Shadcn/ui           |
| Command Parsing  | Custom interpreters |

## 🏁 Getting Started

```bash
git clone https://github.com/joegsuero/terminal-playground.git
cd terminal-playground
yarn install
yarn dev
```

| Command | What it does |
|:---|:---|
| `yarn dev` | Dev server at http://localhost:8080 |
| `yarn test` | Engine tests (Vitest, watch mode) |
| `yarn lint` | ESLint |
| `yarn build` | Production build into `dist/` |

Deploying is a manual step, run from an up-to-date `main`:

```bash
yarn deploy
```

That runs lint, the test suite and the production build first, and only
publishes `dist/` to the `gh-pages` branch if all three pass.

## 🌟 Contributing

We welcome and value all contributions. Focus areas include:

### 🧩 Command Support

- Add new Linux/Docker commands
- Improve existing command interpretations
- Expand error handling scenarios

### 📖 Educational Content

- Develop new lesson modules
- Enhance command explanations
- Create practical examples

### ♿ Accessibility

- Improve screen reader support
- Add keyboard navigation
- Enhance color contrast

### 🚀 Performance

- Optimize terminal rendering
- Reduce bundle size
- Improve startup time

**Process**:

1. Open an issue to discuss your proposal
2. Fork the repository
3. Submit a pull request with:
   - Clear description of changes
   - Relevant tests
   - Updated documentation

See our detailed [CONTRIBUTING.md](CONTRIBUTING.md) for coding standards and workflow.

## 📬 Contact

Connect with me on [LinkedIn](https://www.linkedin.com/in/joegsuero) for:

- Questions about the project
- Professional networking
- Collaboration opportunities

## License

MIT © [José Daniel García](https://github.com/joegsuero) — see [LICENSE](LICENSE).
