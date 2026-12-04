import fs from 'node:fs';
import path from 'node:path';

const USERNAME = process.env.GITHUB_USERNAME || 'Leon-Ning-san';
const DISPLAY_NAME = process.env.DISPLAY_NAME || 'Leon';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!TOKEN) {
  console.error('Missing GITHUB_TOKEN or GH_TOKEN environment variable.');
  process.exit(1);
}

const currentYear = new Date().getUTCFullYear();
const fromIso = `${currentYear}-01-01T00:00:00Z`;
const toIso = `${currentYear}-12-31T23:59:59Z`;

async function graphql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Leon-Ning-san-profile-stats',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

async function fetchStats() {
  const mainQuery = `
    query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        name
        followers { totalCount }
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          restrictedContributionsCount
          totalPullRequestReviewContributions
        }
        repositoriesContributedTo(first: 1, contributionTypes: [COMMIT, ISSUE, PULL_REQUEST, REPOSITORY]) {
          totalCount
        }
        pullRequests(first: 1) { totalCount }
        openIssues: issues(states: OPEN) { totalCount }
        closedIssues: issues(states: CLOSED) { totalCount }
        repositories(first: 100, ownerAffiliations: OWNER, orderBy: { direction: DESC, field: STARGAZERS }) {
          nodes {
            stargazers { totalCount }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    }
  `;

  const data = await graphql(mainQuery, { login: USERNAME, from: fromIso, to: toIso });
  const user = data.user;
  if (!user) throw new Error(`User not found: ${USERNAME}`);

  let totalStars = user.repositories.nodes.reduce((sum, r) => sum + (r.stargazers?.totalCount || 0), 0);
  let hasNext = user.repositories.pageInfo.hasNextPage;
  let after = user.repositories.pageInfo.endCursor;

  while (hasNext && after) {
    const pageQuery = `
      query($login: String!, $after: String!) {
        user(login: $login) {
          repositories(first: 100, ownerAffiliations: OWNER, after: $after, orderBy: { direction: DESC, field: STARGAZERS }) {
            nodes { stargazers { totalCount } }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    `;
    const page = await graphql(pageQuery, { login: USERNAME, after });
    const repos = page.user.repositories;
    totalStars += repos.nodes.reduce((sum, r) => sum + (r.stargazers?.totalCount || 0), 0);
    hasNext = repos.pageInfo.hasNextPage;
    after = repos.pageInfo.endCursor;
  }

  const contrib = user.contributionsCollection;
  const totalCommits = (contrib.totalCommitContributions || 0) + (contrib.restrictedContributionsCount || 0);
  const totalPRs = user.pullRequests.totalCount || 0;
  const totalIssues = (user.openIssues.totalCount || 0) + (user.closedIssues.totalCount || 0);
  const totalReviews = contrib.totalPullRequestReviewContributions || 0;
  const contributedTo = user.repositoriesContributedTo.totalCount || 0;
  const followers = user.followers.totalCount || 0;

  return {
    totalStars,
    totalCommits,
    totalPRs,
    totalIssues,
    totalReviews,
    contributedTo,
    followers,
  };
}

// Classic github-readme-stats rank formula (matches xunchahaha's stats card)
function normalCdf(mean, sigma, to) {
  const z = (to - mean) / Math.sqrt(2 * sigma * sigma);
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-z * z);
  const sign = z < 0 ? -1 : 1;
  return 0.5 * (1 + sign * erf);
}

function calculateRank({ totalCommits, totalPRs, totalIssues, totalStars, followers, contributedTo }) {
  const COMMITS_OFFSET = 1.65;
  const CONTRIBS_OFFSET = 1.65;
  const ISSUES_OFFSET = 1;
  const STARS_OFFSET = 0.75;
  const PRS_OFFSET = 0.5;
  const FOLLOWERS_OFFSET = 0.45;
  const REPO_OFFSET = 1;

  const ALL_OFFSETS =
    CONTRIBS_OFFSET + ISSUES_OFFSET + STARS_OFFSET + PRS_OFFSET + FOLLOWERS_OFFSET + REPO_OFFSET;

  const score =
    (totalCommits * COMMITS_OFFSET +
      totalPRs * PRS_OFFSET +
      totalIssues * ISSUES_OFFSET +
      totalStars * STARS_OFFSET +
      followers * FOLLOWERS_OFFSET +
      contributedTo * REPO_OFFSET) /
    100;

  const percentile = normalCdf(score, 10, ALL_OFFSETS) * 100;
  let level = 'B';
  if (percentile <= 12.5) level = 'S';
  else if (percentile <= 45) level = 'A++';
  else if (percentile <= 60) level = 'A+';
  else if (percentile <= 80) level = 'B+';

  return { level, percentile };
}

function kFormatter(num) {
  return Math.abs(num) > 999
    ? `${Math.sign(num) * Number((Math.abs(num) / 1000).toFixed(1))}k`
    : String(num);
}

function renderCard(stats, rank, theme) {
  const isDark = theme === 'dark';
  const bg = isDark ? '#0d1117' : '#ffffff';
  const border = isDark ? '#c9d1d9' : '#d0d7de';
  const titleColor = isDark ? '#ffffff' : '#1f2328';
  const textColor = isDark ? '#c9d1d9' : '#434d58';
  const ringColor = isDark ? '#d0d7de' : '#24292f';

  const radius = 40;
  const circumference = 2 * Math.PI * radius; // 251.3274...
  const progress = Math.max(0, Math.min(100, 100 - rank.percentile));
  const dashOffset = ((100 - progress) / 100) * circumference;

  const rows = [
    { label: 'Total Stars Earned:', value: kFormatter(stats.totalStars), id: 'stars' },
    { label: `Total Commits (${currentYear}):`, value: kFormatter(stats.totalCommits), id: 'commits' },
    { label: 'Total PRs:', value: kFormatter(stats.totalPRs), id: 'prs' },
    { label: 'Total Issues:', value: kFormatter(stats.totalIssues), id: 'issues' },
    { label: 'Contributed to (last year):', value: kFormatter(stats.contributedTo), id: 'contribs' },
  ];

  const rowsSvg = rows
    .map(
      (row, i) => `
      <g transform="translate(0, ${i * 25})">
        <g class="stagger" style="animation-delay: ${450 + i * 150}ms" transform="translate(25, 0)">
          <text class="stat bold" y="12.5">${row.label}</text>
          <text class="stat bold" x="199.01" y="12.5" data-testid="${row.id}">${row.value}</text>
        </g>
      </g>`
    )
    .join('');

  return `<svg width="495" height="195" viewBox="0 0 495 195" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="descId">
  <title id="titleId">${DISPLAY_NAME}'s GitHub Stats, Rank: ${rank.level}</title>
  <desc id="descId">Total Stars Earned: ${stats.totalStars}, Total Commits (${currentYear}): ${stats.totalCommits}, Total PRs: ${stats.totalPRs}, Total Issues: ${stats.totalIssues}, Contributed to (last year): ${stats.contributedTo}</desc>
  <style>
    .header {
      font: 600 18px 'Segoe UI', Ubuntu, Sans-Serif;
      fill: ${titleColor};
    }
    @supports(-moz-appearance: auto) {
      .header { font-size: 15.5px; }
    }
    .stat {
      font: 600 14px 'Segoe UI', Ubuntu, "Helvetica Neue", Sans-Serif;
      fill: ${textColor};
    }
    @supports(-moz-appearance: auto) {
      .stat { font-size: 12px; }
    }
    .rank-text {
      font: 800 24px 'Segoe UI', Ubuntu, Sans-Serif;
      fill: ${textColor};
    }
    .bold { font-weight: 700; }
    .rank-circle-rim {
      stroke: ${ringColor};
      fill: none;
      stroke-width: 6;
      opacity: 0.2;
    }
    .rank-circle {
      stroke: ${ringColor};
      stroke-dasharray: ${circumference.toFixed(2)};
      stroke-dashoffset: ${dashOffset.toFixed(4)};
      fill: none;
      stroke-width: 6;
      stroke-linecap: round;
      opacity: 0.85;
      transform-origin: -10px 8px;
      transform: rotate(-90deg);
    }
  </style>

  <rect data-testid="card-bg" x="0.5" y="0.5" rx="4.5" height="99%" stroke="${border}" width="494" fill="${bg}" stroke-opacity="1" />

  <g data-testid="card-title" transform="translate(25, 35)">
    <text x="0" y="0" class="header" data-testid="header">${DISPLAY_NAME}'s GitHub Stats</text>
  </g>

  <g data-testid="main-card-body" transform="translate(0, 55)">
    <g data-testid="rank-circle" transform="translate(400, 47.5)">
      <circle class="rank-circle-rim" cx="-10" cy="8" r="${radius}" />
      <circle class="rank-circle" cx="-10" cy="8" r="${radius}" />
      <g class="rank-text">
        <text x="-10" y="8" alignment-baseline="central" dominant-baseline="central" text-anchor="middle">${rank.level}</text>
      </g>
    </g>
    <svg x="0" y="0">${rowsSvg}
    </svg>
  </g>
</svg>
`;
}

const stats = await fetchStats();
const rank = calculateRank(stats);
console.log('Fetched stats:', stats, 'Rank:', rank);

const assetsDir = path.resolve(process.cwd(), 'assets');
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'stats-dark.svg'), renderCard(stats, rank, 'dark'), 'utf8');
fs.writeFileSync(path.join(assetsDir, 'stats-light.svg'), renderCard(stats, rank, 'light'), 'utf8');
console.log('Generated assets/stats-dark.svg and assets/stats-light.svg');
