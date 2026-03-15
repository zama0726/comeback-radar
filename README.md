# ⚡ Comeback Radar — NCAAMB Live Game Analysis

Auto-refreshing dashboard that identifies college basketball comeback scenarios using AI-powered analysis.

---

## 🚀 Deploy to Vercel (5 minutes, no experience needed)

### Step 1: Get your tools ready

You need two accounts (both free):

1. **GitHub account** → https://github.com (sign up if you don't have one)
2. **Vercel account** → https://vercel.com (sign up with your GitHub account)
3. **Anthropic API key** → https://console.anthropic.com
   - Sign up / log in
   - Go to "API Keys" in the sidebar
   - Click "Create Key", copy it, save it somewhere safe

### Step 2: Push this project to GitHub

**Option A — If you have Git installed:**

Open a terminal in this folder and run:
```
git init
git add .
git commit -m "Comeback Radar"
```
Then create a new repo on GitHub (https://github.com/new), name it `comeback-radar`, and follow the instructions to push.

**Option B — Drag and drop (easier):**

1. Go to https://github.com/new
2. Name the repo `comeback-radar`, keep it Public, click "Create repository"
3. On the next page, click "uploading an existing file"
4. Drag ALL the files from this folder into the upload area
5. Click "Commit changes"

### Step 3: Deploy on Vercel

1. Go to https://vercel.com/new
2. It will show your GitHub repos — click **Import** next to `comeback-radar`
3. Under "Framework Preset", select **Vite**
4. Click **Environment Variables** to expand that section
5. Add this variable:
   - **Name:** `ANTHROPIC_API_KEY`
   - **Value:** paste your API key from Step 1
6. Click **Deploy**
7. Wait ~60 seconds. Done! You'll get a URL like `comeback-radar.vercel.app`

### Step 4: You're live! 🎉

Open your Vercel URL. The app will:
- Search for live NCAAMB games every 90 seconds
- Analyze comeback potential using 10+ statistical factors
- Generate AI analyst narratives for each scenario
- Auto-refresh without you touching anything

---

## 🛠 Run locally (for development)

```bash
# Install dependencies
npm install

# Create .env file with your API key
cp .env.example .env
# Edit .env and paste your real API key

# Start dev server
npm run dev
```

Note: The `/api/claude` serverless function only works when deployed to Vercel.
For local development, you'd need to temporarily change the API URL in `src/App.jsx`
back to `https://api.anthropic.com/v1/messages` and add your key to the headers.

---

## 📁 Project Structure

```
comeback-radar-app/
├── api/
│   └── claude.js          ← Serverless proxy (keeps API key secret)
├── src/
│   ├── App.jsx            ← Main app (analysis engine + UI)
│   └── main.jsx           ← React entry point
├── index.html             ← HTML shell
├── package.json           ← Dependencies
├── vite.config.js         ← Build config
├── vercel.json            ← Vercel routing
└── .env.example           ← API key template
```

## 💡 How It Works

1. Every 90 seconds, the app calls Claude (via serverless proxy)
2. Claude uses web search to find live NCAAMB scores & box scores
3. Raw data gets structured into game objects
4. The comeback engine scores each trailing team on 10+ factors:
   - Three-point shooting volume & accuracy
   - Foul trouble differential
   - Turnover creation / steal rate
   - Offensive rebounding & second chances
   - Run history (proven ability to go on runs)
   - Bench depth & fatigue
   - Free throw efficiency (both teams)
   - Paint dominance
   - True shooting efficiency gap
   - Star player performance
5. Claude generates a punchy analyst narrative per game
6. Everything renders in a real-time dashboard
