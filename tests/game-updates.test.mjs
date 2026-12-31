
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const freePort = createServer().listen(0, "127.0.0.1");
await new Promise((resolve) => freePort.once("listening", resolve));
const { port } = freePort.address();
await new Promise((resolve) => freePort.close(resolve));
const origin = "http://127.0.0.1:" + port;
const fixture = fileURLToPath(new URL("./postgres-fixture.cjs", import.meta.url)).replaceAll("\\", "/");
const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));

async function request(path, { cookie, body, status = 200, method = "GET" } = {}) {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  const expected = Array.isArray(status) ? status : [status];
  if (!expected.includes(response.status)) assert.fail(path + " (" + response.status + "): " + (await response.clone().text()).slice(0, 250));
  return response;
}

const post = (path, cookie, body, status) => request(path, { cookie, body, status, method: "POST" });
const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];
const units = (value) => {
  const [whole, fraction = ""] = String(value).split(".");
  return BigInt(whole + fraction.padEnd(4, "0"));
};
const total = (state) => units(state.totalTokens);
const balance = (state, player) => units(state.players.find(({ id }) => id === player.id).tokens);
const points = (state, team) => state.teamScores.find(({ teamId }) => teamId === team).points;
function assertPointChanges(before, after, changes = {}) {
  for (const { teamId } of before.teamScores) {
    assert.equal(points(after, teamId) - points(before, teamId), changes[teamId] ?? 0, teamId);
  }
}

test("Scenariusze gry w odizolowanej bazie PostgreSQL", { timeout: 180_000 }, async (t) => {
  const child = spawn(process.execPath, ["--require", fixture, next, "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, DATABASE_URL: "postgresql://fixture:fixture@local-fixture.invalid/game", OBSERVER_PASSWORD: "hasło-testowe-widowni" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { log += data.toString(); });
  t.after(() => { child.kill(); if (log.includes("Błąd SQL")) console.error(log); });
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null || attempt === 50) assert.fail("Serwer testowy nie wystartował.\n" + log);
    if (await fetch(origin).then((r) => r.ok).catch(() => false)) break;
    await setTimeout(200);
  }

  const browserModule = process.env.GAME_TEST_BROWSER_MODULE;
  const browser = browserModule
    ? await (await import(pathToFileURL(browserModule).href)).chromium.launch({
      executablePath: process.env.GAME_TEST_BROWSER_EXECUTABLE || undefined,
    })
    : null;
  if (browser) t.after(() => browser.close());
  const browserPage = async (cookie, viewport, path) => {
    const context = await browser.newContext({ viewport });
    const [name, value] = cookie.split("=");
    await context.addCookies([{ name, value, url: origin }]);
    const page = await context.newPage();
    await page.goto(origin + path);
    return page;
  };

  const admin = cookieOf(await post("/api/admin/login", undefined, { password: "admin" }));
  async function fixtureQuery(query, params = []) {
    const response = once(child, "message");
    child.send({ query, params });
    const [{ rows, error }] = await response;
    assert.equal(error, undefined);
    return rows;
  }
  const status = async (cookie = admin) => (await request("/api/game/state", { cookie })).json();
  const setSegment = (segmentId) => post("/api/admin/game/segment", admin, { segmentId });
  const move = (segment, action, payload, expected, cookie = admin) => post("/api/segment/" + segment + "/" + action, cookie, payload, expected);
  async function command(segment, key, action, payload = {}, { cookie = admin, expected, revision } = {}) {
    revision ??= (await status(cookie))[key].revision;
    return post("/api/segment/" + segment, cookie, { revision, command: { action, ...payload } }, expected);
  }
  const teamNames = {
    royal: "Asy z Rękawa",
    ruby: "Królowie Blefu",
    emerald: "Ruletkowi Rozbójnicy",
    onyx: "Żetonowi Magnaci",
  };
  const teams = Object.keys(teamNames);
  function assertTeamNames(html, view) {
    for (const name of Object.values(teamNames)) assert.ok(html.includes(name), `${view}: ${name}`);
  }
  const roster = Object.fromEntries(teams.map((team) => [team, []]));
  async function register(team) {
    const nickname = team + (roster[team].length + 1);
    const response = await post("/api/auth/register", undefined, { nickname, teamId: team }, 201);
    const { player } = await response.json();
    const entry = { ...player, cookie: cookieOf(response) };
    roster[team].push(entry);
    return entry;
  }

  await request("/api/game/state", { status: 401 });
  const empty = await status();
  await post("/api/auth/register", undefined, { nickname: " ObSeRwAtOr ", teamId: "royal" }, 400);
  await post("/api/auth/observer", undefined, { password: "obserwator" }, 401);
  const observer = cookieOf(await post("/api/auth/observer", undefined, { password: "hasło-testowe-widowni" }));
  await request("/api/game/state?widok=obserwator", { cookie: admin, status: 401 });
  const watching = await (await request("/api/game/state?widok=obserwator", { cookie: observer })).json();
  assert.deepEqual(watching.players, empty.players);
  assert.equal(total(watching), total(empty));
  const waiting = await request("/obserwator", { cookie: observer });
  assert.match(await waiting.text(), /Widok obserwatora/);
  assert.equal((await fetch(origin + "/obserwator", { redirect: "manual" })).status, 307);
  assert.equal((await fetch(origin + "/admin", { headers: { cookie: observer }, redirect: "manual" })).status, 307);
  assert.equal((await fetch(origin + "/lobby", { headers: { cookie: observer }, redirect: "manual" })).status, 307);
  await post("/api/game/start", observer, undefined, 403);
  await post("/api/admin/game/reset", observer, undefined, 403);
  await post("/api/admin/game/segment", observer, { segmentId: "the-floor" }, 403);
  await post("/api/admin/players/chips", observer, { playerId: 1, tokens: "500" }, 403);
  await command("gold-challenge", "goldSix", "number-vote", { number: 1 }, { cookie: observer, expected: 403 });
  await command("familiada", "familiada", "buzz", {}, { cookie: observer, expected: 403 });
  const landing = await (await request("/")).text();
  const choices = landing.match(/<fieldset[^>]*class="team-fieldset"[^>]*>(.*?)<\/fieldset>/s)?.[1];
  assert.ok(choices, "Wybór drużyny przy rejestracji");
  assert.deepEqual(Array.from(choices.matchAll(/<strong>([^<]+)<\/strong>/g), ([, name]) => name), Object.values(teamNames));
  for (const team of teams) for (let index = 0; index < 5; index++) await register(team);
  const playerCookie = roster.royal[0].cookie;
  assertTeamNames(await (await request("/lobby", { cookie: playerCookie })).text(), "Lobby");
  assert.deepEqual((await status()).teamScores.map(({ teamId }) => teamId), teams);
  await post("/api/game/start", admin);
  assertTeamNames(await (await request("/lobby?widok=zetony", { cookie: playerCookie })).text(), "Punktacja");
  for (const segmentId of ["solenizant", "the-floor", "sport", "melodia", "pojedynki", "one-z-ten", "familiada", "gold-challenge", "gold-six", "alkoholicy", "finale"]) {
    await setSegment(segmentId);
    assert.equal((await status(observer)).game.activeSegment, segmentId);
    const observerHtml = await (await request("/obserwator", { cookie: observer })).text();
    assert.match(observerHtml, new RegExp('data-segment="' + segmentId + '"'));
    assertTeamNames(observerHtml, `Obserwator, ${segmentId}`);
    await request("/lobby", { cookie: playerCookie });
    assertTeamNames(await (await request("/admin", { cookie: admin })).text(), `Prowadzący, ${segmentId}`);
  }

  await t.test("The Floor – materiały, gotowość, zegar, prywatne odpowiedzi i rozliczenie", async () => {
    await setSegment("the-floor");
    const player = roster.emerald[0];
    const manifest = await (await request("/api/segment/floor/preload?katalog=1", { cookie: admin })).json();
    assert.deepEqual(manifest.issues, []);
    const observerManifest = await (await request("/api/segment/floor/preload", { cookie: observer })).json();
    assert.equal(observerManifest, null);
    await request("/api/segment/floor/preload?katalog=1", { cookie: observer, status: 403 });
    assert.equal(manifest.urls.length, new Set(manifest.urls).size);
    assert.equal(Object.values(manifest.labels).filter((label) => label.startsWith("Politycy")).length, 50);
    assert.equal(Object.values(manifest.labels).filter((label) => label.startsWith("Lokalne miejsca")).length, 49);
    assert.equal(Object.values(manifest.labels).filter((label) => label.startsWith("Logotypy")).length, 34);
    const newCategories = [
      ["o-nich-bylo-glosno-w-2026", "O nich było głośno w 2026"],
      ["podaj-nazwe-panstwa-na-podstawie-charakterystycznego-budynku-osoby-miejsca-lub-flagi", "Państwa po obrazach"],
      ["podaj-nazwe-panstwa-ktorego-stolice-widzisz", "Państwa po stolicach"],
    ];
    for (const [, name] of newCategories) {
      assert.equal(Object.values(manifest.labels).filter((label) => label.startsWith(name + ",")).length, 30);
    }
    const logos = JSON.parse(await readFile("public/the floor/loga/logotypy_the_floor_poprawione_id.json", "utf8"));
    assert.equal(logos.count, 34);
    assert.equal(logos.items.length, logos.count);
    assert.ok(logos.items.every(({ answer }) => !["Dior", "Zara", "Porsche", "DHL"].includes(answer)));
    for (let start = 0; start < manifest.urls.length; start += 8) {
      await Promise.all(manifest.urls.slice(start, start + 8).map(async (url) => {
        const image = await request(url);
        assert.match(image.headers.get("content-type"), /^image\//);
        assert.match(image.headers.get("cache-control"), /immutable/);
        assert.ok((await image.arrayBuffer()).byteLength > 100, url);
      }));
    }
    await request("/the%20floor/politycy/politycy_the_floor.json", { status: 404 });
    await request("/the%20floor/stolice/The_Floor_stolice.json", { status: 404 });
    const arithmetic = JSON.parse(await readFile("public/the floor/działania/The_Floor_DZIALANIA_100_z_obrazami.json", "utf8"));
    assert.equal(arithmetic.items.length, 100);
    for (const item of arithmetic.items) {
      const [, left, operator, right] = /^(\d+) (×|\+|−) (\d+)$/.exec(item.expression);
      const a = +left, b = +right;
      const answer = operator === "×" ? a * b : operator === "+" ? a + b : a - b;
      assert.equal(+item.answer, answer);
      assert.ok(answer >= 0 && (operator !== "×" || Math.max(a, b) <= 10));
    }
    const host = randomUUID(), remote = randomUUID(), disconnected = randomUUID();
    let selected = null;
    const report = (cookie, deviceId, decoded) => post("/api/segment/floor/preload", cookie,
      { deviceId, version: selected?.version ?? null, decoded, failed: [] });
    const configureFloor = async (categoryId, expected, chooseInBrowser) => {
      const current = (await status()).theFloor.currentDuel;
      assert.equal((await status(observer)).theFloor.content, null);
      if (chooseInBrowser) await chooseInBrowser();
      else await move("floor", "configure", { eventId: current.id, teamAId: "royal", teamBId: "ruby", categoryId }, expected);
      if (expected) return;
      selected = await (await request("/api/segment/floor/preload", { cookie: admin })).json();
      const publicManifest = await (await request("/api/segment/floor/preload", { cookie: observer })).json();
      assert.equal(selected.version, publicManifest.version);
      assert.deepEqual(selected.urls, publicManifest.urls);
      assert.deepEqual(publicManifest.labels, {});
      assert.ok(selected.urls.length < manifest.urls.length);
      assert.equal((await status(observer)).theFloor.currentDuel.categoryVersion, selected.version);
      await report(admin, host, selected.urls.length);
    };
    await post("/api/segment/floor/preload", observer, { deviceId: randomUUID(), version: manifest.version, decoded: 0, failed: [] }, 403);
    await report(player.cookie, remote, 0);
    await report(roster.onyx[4].cookie, disconnected, 0);
    const before = await status();
    await move("floor", "start");
    const originalCategories = ["znajome-twarze", "lokalne-miejsca", "loga", "od-tylu", "dzialania", "rebusy", "politycy"];
    const categoryIds = [...originalCategories, ...newCategories.map(([id]) => id)];
    assert.deepEqual((await status()).theFloor.categories.map(({ id }) => id).sort(), categoryIds.sort());
    assert.ok((await status()).theFloor.duels.every(({ categoryId }) => !categoryId));
    await fixtureQuery("DELETE FROM the_floor_duels WHERE sequence >= 7");
    await move("floor", "configure", { teamAId: "royal", teamBId: "ruby" }, 400);
    await configureFloor("brak-kategorii", 409);
    await configureFloor("znajome-twarze", undefined, browser && (async () => {
      const page = await browserPage(admin, { width: 1280, height: 900 }, "/admin");
      const confirm = page.getByRole("button", { name: "Zatwierdź kategorię i otwórz zakłady" });
      assert.ok(await confirm.isDisabled());
      await page.getByRole("group", { name: "Wybierz pierwszą drużynę" }).getByRole("button", { name: /Asy z Rękawa/ }).click();
      await page.getByRole("group", { name: "Wybierz drugą drużynę" }).getByRole("button", { name: /Królowie Blefu/ }).click();
      assert.ok(await confirm.isDisabled());
      const variants = page.getByRole("group", { name: "Wariant The Floor na ten pojedynek" });
      const catalog = (await status()).theFloor.categories;
      assert.equal(await variants.getByRole("button").count(), catalog.length);
      for (const { name } of catalog) assert.ok(await variants.getByText(name, { exact: true }).isVisible(), name);
      await page.getByLabel("Szukaj kategorii").fill("znajome");
      assert.equal(await variants.getByRole("button").count(), 1);
      await page.getByRole("button", { name: /Znajome twarze/ }).click();
      const saved = page.waitForResponse((response) => response.url().endsWith("/api/segment/floor/configure"));
      await confirm.click();
      assert.equal((await saved).status(), 200);
      await page.context().close();
    }));
    const faces = JSON.parse(await readFile("public/the floor/znajome-twarze/znane_twarze_z_obrazami.json", "utf8"));
    assert.equal(selected.urls.length, faces.items.length);
    assert.equal(units((await status()).theFloor.currentDuel.betStake), 40000n);
    await move("floor", "bet", { targetTeamId: "royal" }, 403, observer);
    await move("floor", "bet", { targetTeamId: "royal" }, 409, roster.ruby[0].cookie);
    const undersupplied = roster.emerald[4];
    const setBalance = (tokens) => post("/api/admin/players/chips", admin, { playerId: undersupplied.id, tokens });
    await setBalance("3.9999");
    await move("floor", "bet", { targetTeamId: "royal" }, 409, undersupplied.cookie);
    await setBalance(before.players.find(({ id }) => id === undersupplied.id).tokens);
    const correctBettors = roster.emerald.slice(0, 4);
    const incorrectBettors = roster.onyx.slice(0, 2);
    for (const bettor of correctBettors) await move("floor", "bet", { targetTeamId: "royal" }, 200, bettor.cookie);
    for (const bettor of incorrectBettors) await move("floor", "bet", { targetTeamId: "ruby" }, 200, bettor.cookie);
    const reserved = await status();
    assert.equal(total(reserved) + 240000n, total(before));
    for (const bettor of [...correctBettors, ...incorrectBettors]) {
      assert.equal(balance(before, bettor), 1000000n);
      assert.equal(balance(reserved, bettor), 960000n);
    }
    const bettingPage = await request("/lobby?widok=segment", { cookie: undersupplied.cookie });
    const bettingHtml = (await bettingPage.text()).replaceAll("<!-- -->", "");
    assert.match(bettingHtml, /8 żetonów wypłaty/);
    for (const team of ["royal", "ruby"]) assert.ok(bettingHtml.includes(`Stawiam na ${teamNames[team]}</button>`));
    await move("floor", "start-duel", { deviceId: host }, 409);
    await report(player.cookie, remote, selected.urls.length);
    await post("/api/auth/logout", roster.onyx[4].cookie);
    const rejoin = await post("/api/auth/register", undefined, { nickname: roster.onyx[4].nickname, teamId: "onyx" });
    roster.onyx[4].cookie = cookieOf(rejoin);
    await move("floor", "start-duel", { deviceId: host });
    const first = (await status()).theFloor;
    const publicFirst = (await status(player.cookie)).theFloor;
    assert.equal(first.currentDuel.teamATimeSeconds, 45);
    assert.equal(publicFirst.currentDuel.activeTeamId, "royal");
    assert.equal(publicFirst.content.prompt.url, first.content.prompt.url);
    assert.equal(publicFirst.content.adminAnswer, undefined);
    assert.equal((await status(observer)).theFloor.content.adminAnswer, undefined);
    assert.equal((await status(observer)).theFloor.currentDuel.viewerBetTargetTeamId, null);
    const face = faces.items.find(({ name }) => name === first.content.adminAnswer);
    assert.ok(face, "Klucz należy do wybranej kategorii");
    const faceBody = Buffer.from(await (await request(first.content.prompt.url)).arrayBuffer());
    assert.deepEqual(faceBody, Buffer.from(face.image.split(",")[1], "base64"));
    assert.ok(selected.urls.includes(first.content.prompt.url));
    await move("floor", "advance", { action: "reveal", eventId: first.currentDuel.id, itemIndex: first.currentDuel.itemIndex }, 403, player.cookie);
    await move("floor", "advance", { action: "reveal", eventId: first.currentDuel.id, itemIndex: first.currentDuel.itemIndex });
    assert.equal((await status(observer)).theFloor.content.revealedAnswer, first.content.adminAnswer);
    const floorHtml = await (await request("/obserwator", { cookie: observer })).text();
    assert.match(floorHtml, /floor-prompt-frame/);
    const styles = await readFile("src/app/globals.css", "utf8");
    assert.ok(/\.floor-prompt-frame\s*\{[^}]*block-size:/.test(styles));
    const tvPages = browser ? await Promise.all([
      browserPage(observer, { width: 1920, height: 1080 }, "/obserwator"),
      browserPage(observer, { width: 390, height: 844 }, "/obserwator"),
    ]) : [];
    const readFloorLayout = async (page, url) => {
      await page.waitForFunction((expected) => {
        const image = document.querySelector('.floor-prompt-image[data-visible="true"]');
        return image?.getAttribute("src") === expected && image.naturalWidth > 0;
      }, url);
      const frame = await page.locator(".floor-prompt-frame").boundingBox();
      const clocks = await page.locator(".floor-duelists-live").boundingBox();
      const scroll = await page.evaluate(() => window.scrollY);
      return { frame, clocks, scroll };
    };
    const previousLayouts = await Promise.all(tvPages.map((page) => readFloorLayout(page, first.content.prompt.url)));
    await move("floor", "advance", { action: "correct" });
    const second = (await status(player.cookie)).theFloor;
    assert.equal(second.currentDuel.activeTeamId, "ruby");
    assert.notEqual(second.content.prompt.url, first.content.prompt.url);
    assert.equal(second.content.revealedAnswer, undefined);
    assert.ok(selected.urls.includes(second.content.prompt.url));
    assert.deepEqual(await Promise.all(tvPages.map((page) => readFloorLayout(page, second.content.prompt.url))), previousLayouts);
    await Promise.all(tvPages.map((page) => page.context().close()));
    for (let pass = 0; pass < 15 && (await status()).theFloor.stage === "live"; pass++) await move("floor", "advance", { action: "pass" });
    const finish = { eventId: first.currentDuel.id, winnerTeamId: "royal" };
    await move("floor", "end", finish);
    const after = await status();
    assert.deepEqual(after.teamScores, before.teamScores.map((score) => ({
      ...score, points: score.points + (score.teamId === "royal" ? 1 : 0),
    })));
    assert.deepEqual((await status(player.cookie)).teamScores, after.teamScores);
    assert.deepEqual((await status(observer)).teamScores, after.teamScores);
    assert.equal(total(after), total(before));
    for (const member of roster.ruby) assert.equal(balance(after, member) - balance(before, member), -32000n);
    for (const member of roster.royal) assert.equal(balance(after, member) - balance(before, member), 16000n);
    for (const bettor of correctBettors) {
      const snapshot = await status(bettor.cookie);
      assert.equal(balance(snapshot, bettor), 1040000n);
      assert.equal(units(snapshot.theFloor.currentDuel.viewerBetPayout), 80000n);
    }
    for (const bettor of incorrectBettors) {
      const snapshot = await status(bettor.cookie);
      assert.equal(balance(snapshot, bettor), 960000n);
      assert.equal(units(snapshot.theFloor.currentDuel.viewerBetPayout), 0n);
    }
    await move("floor", "end", finish, 409);
    for (let refresh = 0; refresh < 2; refresh++) {
      const page = await request("/lobby?widok=segment", { cookie: player.cookie });
      const html = await page.text();
      assert.match(html, /Otrzymujesz 8 żetonów/);
      assert.ok(html.includes(`<h1>Wygrywa <em>${teamNames.royal}</em>.</h1>`));
      const refreshed = await status(player.cookie);
      assert.deepEqual(refreshed.players, after.players);
      assert.deepEqual(refreshed.teamScores, after.teamScores);
    }
    const reconnected = await post("/api/auth/register", undefined, { nickname: player.nickname, teamId: "onyx" });
    assert.deepEqual((await reconnected.json()).player, after.players.find(({ id }) => id === player.id));
    const reconnectedCookie = cookieOf(reconnected);
    assertTeamNames(await (await request("/lobby?widok=lobby", { cookie: reconnectedCookie })).text(), "Ponowne dołączenie");
    const reconnectedState = await status(reconnectedCookie);
    assert.deepEqual(reconnectedState.players, after.players);
    assert.deepEqual(reconnectedState.teamScores, after.teamScores);

    for (const [categoryId, itemCount] of [["lokalne-miejsca", 49], ["loga", 34]]) {
      await move("floor", "next");
      assert.equal((await status()).theFloor.currentDuel.categoryId, "");
      assert.ok((await status()).theFloor.categories.some(({ id }) => id === "znajome-twarze"));
      await configureFloor(categoryId);
      await report(player.cookie, remote, selected.urls.length);
      await move("floor", "start-duel", { deviceId: host });
      const duel = (await status()).theFloor;
      assert.equal(duel.currentDuel.categoryId, categoryId);
      assert.equal(duel.content.itemCount, itemCount);
      assert.equal(duel.content.prompt.kind, "image");
      assert.ok(duel.content.adminAnswer);
      await move("floor", "advance", { action: "correct" });
      assert.notEqual((await status()).theFloor.content.prompt.url, duel.content.prompt.url);
      for (let pass = 0; pass < 15 && (await status()).theFloor.stage === "live"; pass++) await move("floor", "advance", { action: "pass" });
      await move("floor", "end", finish, 409);
      const nextFinish = { eventId: duel.currentDuel.id, winnerTeamId: "ruby" };
      await move("floor", "end", nextFinish, 403, player.cookie);
      await move("floor", "end", nextFinish);
    }
    const settled = await status();
    assert.equal(points(settled, "royal") - points(before, "royal"), 1);
    assert.equal(points(settled, "ruby") - points(before, "ruby"), 2);
    assert.equal(total(settled), total(before));
    await setSegment("finale");
    assert.equal((await status()).finale.ranking[0].teamId, "ruby");
    await command("finale", "finale", "confirm-finalists", { teams: ["ruby", "royal"] });
    await command("finale", "finale", "start");
    await command("finale", "finale", "restart");
    await setSegment("the-floor");
    for (const [categoryId, promptKind] of [
      ["od-tylu", "text"], ["dzialania", "text"], ["rebusy", "image"], ["politycy", "image"],
      ...newCategories.map(([id]) => [id, "image"]),
    ]) {
      await move("floor", "next");
      await configureFloor(categoryId);
      await report(player.cookie, remote, selected.urls.length);
      await move("floor", "start-duel", { deviceId: host });
      const { content, currentDuel } = (await status()).theFloor;
      assert.equal(currentDuel.categoryId, categoryId);
      assert.equal(content.prompt.kind, promptKind);
      assert.ok(content.adminAnswer);
      const publicContent = (await status(observer)).theFloor.content;
      assert.deepEqual(publicContent.prompt, content.prompt);
      assert.equal(publicContent.adminAnswer, undefined);
      await fixtureQuery("UPDATE the_floor_duels SET turn_started_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [currentDuel.id]);
      await move("floor", "timeout");
      await move("floor", "end", { eventId: currentDuel.id, winnerTeamId: "royal" });
    }
    await move("floor", "next");
    assert.equal((await status()).theFloor.stage, "results");
    await move("floor", "restart");
    const restarted = await status();
    assert.deepEqual(restarted.teamScores, before.teamScores);
    assert.deepEqual(restarted.players, settled.players);
    await move("floor", "start");
    for (let round = 0; round < 2; round++) {
      await configureFloor("dzialania");
      await report(player.cookie, remote, 0);
      await move("floor", "start-duel", { deviceId: host });
      const { id } = (await status()).theFloor.currentDuel;
      await fixtureQuery("UPDATE the_floor_duels SET turn_started_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [id]);
      await move("floor", "timeout");
      await move("floor", "end", { eventId: id, winnerTeamId: "royal" });
      await move("floor", "next");
    }
    assert.deepEqual((await status()).theFloor.duels.slice(0, 3).map(({ categoryId }) => categoryId), ["dzialania", "dzialania", ""]);
    await move("floor", "restart");
  });

  await t.test("Pojedynki – cztery punkty, korekta, ponowienia i rozliczenia zakładów", async () => {
    await setSegment("pojedynki");
    await move("pojedynki", "start");
    await register("royal");
    const bettor = roster.onyx[0];
    const initial = await status();
    let previousFinish;
    for (const targetTeamId of ["royal", "ruby", null, "royal"]) {
      await move("pojedynki", "configure", { teamAId: "royal", teamBId: "ruby" });
      const duel = (await status()).pojedynki.currentDuel;
      assert.equal(units(duel.betStake), 40000n);
      const blocked = duel.sequence === 3;
      const finish = { eventId: duel.id, winnerTeamId: "royal" };
      if (blocked) await post("/api/admin/players/chips", admin, { playerId: roster.ruby[0].id, tokens: "0.7999" });
      const before = await status();
      if (targetTeamId) {
        await move("pojedynki", "bet", { targetTeamId }, 200, bettor.cookie);
        await move("pojedynki", "bet", { targetTeamId }, 409, bettor.cookie);
        assert.equal(balance(await status(bettor.cookie), bettor) - balance(before, bettor), -40000n);
      }
      await move("pojedynki", "start-duel");
      if (previousFinish) await move("pojedynki", "finish", previousFinish, 409);
      if (blocked) {
        const pending = await status(bettor.cookie);
        const error = await move("pojedynki", "finish", finish, 409);
        assert.match((await error.json()).error, /ma za mało żetonów/);
        const unchanged = await status(bettor.cookie);
        assert.equal(total(unchanged) + 40000n, total(before));
        assert.deepEqual(unchanged.players, pending.players);
        assert.deepEqual(unchanged.pojedynki, pending.pojedynki);
        assertPointChanges(before, unchanged);
        await post("/api/admin/players/chips", admin, { playerId: roster.ruby[0].id, tokens: "100" });
      }
      const liquid = total(await status());
      if (duel.sequence === 0) {
        const path = "/api/segment/pojedynki/finish";
        const responses = await Promise.all([post(path, admin, finish, [200, 409]), post(path, admin, finish, [200, 409])]);
        assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
      } else await move("pojedynki", "finish", finish);
      const after = await status();
      assertPointChanges(before, after, { royal: 1 });
      assert.equal(total(after), liquid + (targetTeamId ? 40000n : 0n));
      if (targetTeamId === "royal") assert.equal(balance(after, bettor) - balance(before, bettor), 40000n);
      if (targetTeamId === "ruby") {
        assert.equal(balance(after, bettor) - balance(before, bettor), -40000n);
        for (const [index, member] of roster.royal.entries()) {
          assert.equal(balance(after, member) - balance(before, member), index < 4 ? 6667n : 6666n);
        }
      }
      previousFinish = finish;
      await move("pojedynki", "next");
    }
    const completed = await status();
    assert.equal(completed.pojedynki.stage, "results");
    assertPointChanges(initial, completed, { royal: 4 });
    const { id: eventId, scoreRevision: correctionRevision } = completed.pojedynki.duels[0];
    const correction = { eventId, correctionRevision, winnerTeamId: "ruby" };
    await move("pojedynki", "finish", correction, 403, bettor.cookie);
    await move("pojedynki", "finish", { ...correction, winnerTeamId: "onyx" }, 409);
    await move("pojedynki", "finish", correction);
    await move("pojedynki", "finish", correction, 409);
    await setSegment("finale");
    const qualification = await status();
    assert.deepEqual(qualification.finale.eligibleOrders, [["royal", "ruby"]]);
    assert.deepEqual(qualification.finale.ranking.slice(0, 2).map(({ teamId, points }) => [teamId, points]), [["royal", 3], ["ruby", 1]]);
    await setSegment("pojedynki");
    const corrected = await status(bettor.cookie);
    assert.match(await (await request("/admin", { cookie: admin })).text(), /Korekta punktacji drużyn/);
    assert.equal(corrected.pojedynki.duels[0].winnerTeamId, "ruby");
    assertPointChanges(completed, corrected, { royal: -1, ruby: 1 });
    assert.deepEqual(corrected.players, completed.players);
    assert.deepEqual(corrected.teamScores, (await status(roster.ruby[0].cookie)).teamScores);
    await move("pojedynki", "restart");
    assertPointChanges(initial, await status());
    assert.deepEqual((await status()).players, completed.players);
  });


  await t.test("SOLENIZANT, SPORT i Familiada – punktacja i wspólna reguła zakładów", async () => {
    await setSegment("solenizant");
    await move("solenizant", "start");
    for (let questionIndex = 0; questionIndex < 6; questionIndex++) {
      if (questionIndex === 2) {
        const page = await request("/obserwator", { cookie: observer });
        assert.match(await page.text(), /Co wrzucił Kamil pani od geografii/);
      }
      await move("solenizant", "scoring", { questionIndex });
      await move("solenizant", "score", { questionIndex, teamIds: teams });
      await move("solenizant", "score", { questionIndex, teamIds: teams }, 409);
    }
    assert.ok((await status()).teamScores.every((row) => row.points === 6));

    await setSegment("sport");
    await move("sport", "start");
    const pairA = { teamAId: "royal", teamBId: "ruby" };
    const pairB = { teamAId: "emerald", teamBId: "onyx" };
    const assignments = teams.flatMap((teamId) => roster[teamId].map((player, index) => ({ teamId, playerId: player.id, number: index + 1 })));
    await move("sport", "configure", { pairA, pairB, assignments });
    await move("sport", "start-challenges");
    const beforeSport = await status();
    await move("sport", "bet", { targetTeamId: "royal" }, 200, roster.emerald[0].cookie);
    await move("sport", "bet", { targetTeamId: "ruby" }, 200, roster.onyx[0].cookie);
    await move("sport", "start-challenge");
    let firstFinish;
    for (let index = 0; index < 8; index++) {
      const before = await status();
      const { currentChallenge } = before.sport;
      assert.equal(currentChallenge.sequence, index);
      assert.equal(units(currentChallenge.betStake), 40000n);
      const winnerTeamId = currentChallenge.pairSlot === "a" ? "royal" : "emerald";
      if (index > 0) {
        await move("sport", "start-challenge");
        if (index === 2) await move("sport", "finish", firstFinish, 409);
      }
      const finish = { eventId: currentChallenge.id, winnerTeamId };
      await move("sport", "finish", finish);
      await move("sport", "finish", finish, 409);
      const after = await status(roster.emerald[0].cookie);
      assertPointChanges(before, after, { [winnerTeamId]: 1 });
      if (index === 0) {
        assert.equal(balance(after, roster.emerald[0]) - balance(beforeSport, roster.emerald[0]), 40000n);
        assert.equal(balance(after, roster.onyx[0]) - balance(beforeSport, roster.onyx[0]), -40000n);
        assert.equal(units(after.sport.currentChallenge.viewerBetPayout), 80000n);
        assert.match(await (await request("/lobby?widok=segment", { cookie: roster.emerald[0].cookie })).text(), /Wypłata brutto to 8 żetonów/);
      } else assert.deepEqual(after.players, before.players);
      if (index === 0) firstFinish = finish;
      await move("sport", "next");
    }
    const afterMain = await status();
    assertPointChanges(beforeSport, afterMain, { royal: 4, emerald: 4 });
    const { id: eventId, scoreRevision: correctionRevision } = afterMain.sport.challenges[2];
    await move("sport", "finish", { eventId, correctionRevision, winnerTeamId: "ruby" });
    const afterCorrection = await status();
    assertPointChanges(afterMain, afterCorrection, { royal: -1, ruby: 1 });
    assert.deepEqual(afterCorrection.players, afterMain.players);
    let previousBonus;
    for (const [index, points] of [7, 3].entries()) {
      await move("sport", "bonus-configure", { requirements: teams.map((teamId) => ({ teamId, limbs: 2 })) });
      await move("sport", "bonus-start");
      const before = await status();
      const bonus = { eventId: before.sport.currentBonus.id, winnerTeamId: teams[index], points };
      if (previousBonus) await move("sport", "bonus-finish", previousBonus, 409);
      await move("sport", "bonus-finish", bonus);
      await move("sport", "bonus-finish", bonus, 409);
      const after = await status();
      assertPointChanges(before, after, { [teams[index]]: points });
      assert.deepEqual(after.players, before.players);
      previousBonus = bonus;
      await move("sport", "next");
    }
    assert.equal((await status()).sport.stage, "results");
    assert.equal(total(await status()), total(beforeSport));
    await move("sport", "restart");
    assertPointChanges(beforeSport, await status(), { royal: 7, ruby: 3 });

    await setSegment("familiada");
    const fam = (action, payload, options) => command("familiada", "familiada", action, payload, options);
    const bettor = roster.onyx[2];
    const secondBettor = roster.royal[0];
    await post("/api/admin/players/chips", admin, { playerId: secondBettor.id, tokens: "100" });
    await fam("configure", { teams });
    await fam("start");
    await fam("open-betting");
    const beforeFam = await status();
    assert.equal(units(beforeFam.familiada.matches[0].betStake), 80000n);
    assert.equal(balance(beforeFam, bettor), 1000000n);
    await fam("bet", { teamId: "royal" }, { cookie: observer, expected: 403 });
    await fam("bet", { teamId: "royal" }, { cookie: roster.ruby[0].cookie, expected: 409 });
    await fam("bet", { teamId: "royal" }, { cookie: bettor.cookie });
    await fam("bet", { teamId: "royal" }, { cookie: bettor.cookie, expected: 409 });
    const reserved = await status();
    assert.equal(total(reserved) + 80000n, total(beforeFam));
    assert.equal(balance(reserved, bettor), 920000n);
    await fam("close-betting");
    for (let index = 0; index < 4; index++) {
      const members = [roster.royal[0], roster.ruby[0]];
      await fam("start-question", { players: members.map((player) => player.id) });
      await fam("activate");
      await fam("buzz", {}, { cookie: members[0].cookie });
      const board = (await status(bettor.cookie)).familiada.round;
      assert.ok(board.answers.every((answer) => answer.revealed === null));
      const publicBoard = (await status(observer)).familiada.round;
      assert.equal(publicBoard.adminAnswers, undefined);
      assert.deepEqual(publicBoard.answers, board.answers);
      const count = board.answers.length;
      if (index === 0) {
        await fam("confirm-match", { teamId: "royal" }, { expected: 409 });
        await fam("answer", { position: 1 });
        assert.equal((await status(observer)).familiada.round.answers[0].revealed.text, "W kościele");
        await fam("answer", { position: 1 }, { expected: 409 });
        for (let strike = 1; strike <= 3; strike++) {
          await fam("mistake");
          const current = (await status()).familiada;
          assert.equal(current.round.strikes, strike);
          assert.equal(current.round.pool, 5);
          assert.equal(current.stage, strike === 3 ? "steal" : "play");
        }
        await fam("answer", { position: 2 });
        await fam("answer", { position: 3 });
        const current = (await status()).familiada;
        assert.equal(current.round.winner, "ruby");
        assert.equal(current.round.pool, 9);
      } else {
        let pool = 0;
        for (const { position } of board.answers) {
          await fam("answer", { position });
          pool += count - position + 1;
          const { round } = (await status(bettor.cookie)).familiada;
          assert.equal(round.answers[position - 1].revealed.points, count - position + 1);
          assert.equal(round.pool, pool);
        }
      }
      await fam("next");
      assertPointChanges(beforeFam, await status());
    }
    const ready = (await status()).familiada;
    assert.deepEqual(ready.matches[0].scores, [108, 9]);
    await fam("confirm-match", { teamId: "ruby" }, { expected: 409 });
    await fam("confirm-match", { teamId: "royal" }, { revision: ready.revision });
    const afterFam = await status();
    assertPointChanges(beforeFam, afterFam, { royal: 1 });
    assert.equal(total(afterFam), total(beforeFam));
    assert.equal(balance(afterFam, bettor), 1080000n);
    for (const member of roster.ruby) assert.equal(balance(afterFam, member) - balance(beforeFam, member), -16000n);
    const winnerBet = (await status(bettor.cookie)).familiada.matches[0].viewerBet;
    assert.equal(units(winnerBet.stake), 80000n);
    assert.equal(units(winnerBet.payout), 160000n);
    await fam("confirm-match", { teamId: "royal" }, { revision: ready.revision, expected: 409 });
    await fam("correct-match", { matchIndex: 0, teamId: "ruby" }, { expected: 409 });
    await fam("next");
    await fam("open-betting");
    assert.equal(balance(afterFam, secondBettor), 1000000n);
    await fam("bet", { teamId: "onyx" }, { cookie: secondBettor.cookie });
    await fam("bet", { teamId: "onyx" }, { cookie: bettor.cookie, expected: 409 });
    assert.equal(balance(await status(secondBettor.cookie), secondBettor) - balance(afterFam, secondBettor), -80000n);
    await fam("close-betting");
    for (const [index, leader] of [0, 1, 1, 0].entries()) {
      const members = [roster.emerald[0], roster.onyx[0]];
      await fam("start-question", { players: members.map((player) => player.id) });
      await fam("respondent", { playerId: members[leader].id });
      await fam("answer", { position: index === 3 ? 2 : 1 });
      if (index === 3) await fam("mistake");
      for (let attempt = 0; attempt < 4; attempt++) await fam("mistake");
      const { round } = (await status()).familiada;
      assert.equal(round.stealFailed, true);
      assert.equal(round.winner, members[leader].teamId);
      await fam("next");
      assertPointChanges(afterFam, await status());
    }
    assert.deepEqual((await status()).familiada.matches[1].scores, [11, 11]);
    await fam("confirm-match", { teamId: "emerald" });
    await fam("complete");
    const complete = await status();
    assert.equal(complete.familiada.stage, "completed");
    assert.equal(total(complete), total(beforeFam));
    assert.equal(balance(complete, secondBettor), 920000n);
    const lost = (await status(secondBettor.cookie)).familiada.matches[1].viewerBet;
    assert.equal(lost.result, "lost");
    assert.equal(units(lost.stake), 80000n);
    assert.equal(units(lost.payout), 0n);
    assertPointChanges(beforeFam, complete, { royal: 1, emerald: 1 });
    await fam("correct-match", { matchIndex: 1, teamId: "onyx" }, { revision: complete.familiada.revision });
    await fam("correct-match", { matchIndex: 1, teamId: "emerald" }, { revision: complete.familiada.revision, expected: 409 });
    const corrected = await status(bettor.cookie);
    assertPointChanges(beforeFam, corrected, { royal: 1, onyx: 1 });
    assert.deepEqual(corrected.players, complete.players);
    assert.deepEqual(corrected.familiada.matches[1].scores, [11, 11]);
    await fam("restart");
    assertPointChanges(beforeFam, await status());
  });

  await t.test("ALKOHOLICY – remis w Kalamburach, dwa niezależne pojedynki i brak punktów za wygraną", async () => {
    await setSegment("alkoholicy");
    const alk = (action, payload, options) => command("alkoholicy", "alkoholicy", action, payload, options);
    await alk("start");
    await alk("order", { teams });
    await alk("open-charades");
    const bettor = roster.onyx[0];
    const beforeCharades = total(await status());
    await alk("bet", { game: 1, teamId: "royal" }, { cookie: bettor.cookie });
    assert.equal(total(await status()) + 20000n, beforeCharades);
    await alk("start-charades");
    for (const teamId of teams) {
      await alk("score-charades", { teamId, points: 1 });
      await alk("next-team");
    }
    await alk("settle-charades");
    assert.equal(total(await status()), beforeCharades);
    assert.equal((await status(bettor.cookie)).alkoholicy.charadesMarket.viewerBet.result, "refunded");
    await alk("next-game");
    const before = await status();
    for (const [index, opponent] of ["ruby", "emerald"].entries()) {
      await alk("duel-teams", { teams: ["royal", opponent] });
      await alk("open-duel");
      const open = await status();
      assert.equal(units(open.alkoholicy.duelMarket.betStake), 40000n);
      await alk("bet", { game: 2 + index, teamId: index ? opponent : "royal" }, { cookie: bettor.cookie });
      assert.equal(balance(await status(bettor.cookie), bettor) - balance(open, bettor), -40000n);
      await alk("start-duel");
      await alk("finish-duel", { teamId: "royal" });
      await alk("finish-duel", { teamId: "royal" }, { expected: 409 });
      const settled = await status(bettor.cookie);
      assert.equal(total(settled), total(open));
      assert.equal(balance(settled, bettor) - balance(open, bettor), index === 0 ? 40000n : -40000n);
      if (index === 0) {
        await alk("complete", {}, { expected: 409 });
        await alk("next-duel");
      }
    }
    const after = await status();
    assert.equal(total(after), total(before));
    assert.deepEqual(after.teamScores, before.teamScores);
    const firstDuel = (await status(bettor.cookie)).alkoholicy.duelMarkets[0].viewerBet;
    assert.equal(firstDuel.result, "won");
    assert.equal(units(firstDuel.payout), 80000n);
    assert.equal((await status(bettor.cookie)).alkoholicy.duelMarkets[1].viewerBet.result, "lost");
    await alk("complete");
  });

  await t.test("Jaka to melodia – pięć piosenek, dwa punkty i składki po 5 żetonów", async () => {
    await setSegment("melodia");
    await move("melodia", "configure", { teamIds: teams });
    await move("melodia", "start");
    let songId;
    for (const [index, team] of ["royal", "ruby", "emerald", "ruby", "onyx"].entries()) {
      const { currentSong, songs } = (await status()).melodia;
      songId = currentSong.id;
      assert.equal(songs.length, 5);
      await move("melodia", "scoring", { songId });
      const player = (await status(roster.onyx[0].cookie)).melodia;
      assert.equal(player.currentSong.id, songId);
      assert.equal(player.currentSong.bids, undefined);
      await move("melodia", "score", { songId, winnerTeamId: team, artistCorrect: index === 0 || index === 1, titleCorrect: index === 0 || index === 3 });
      if (index < 4) await move("melodia", "next", { songId });
    }
    assert.deepEqual((await status()).melodia.leadingTeamIds, ["royal", "ruby"]);
    await move("melodia", "winner", { songId, winnerTeamId: "emerald" }, 409);
    await move("melodia", "winner", { songId, winnerTeamId: "royal" });
    const preview = (await status()).melodia.transferPreview;
    const payload = { songId, winnerTeamId: "royal", rosterIds: preview.map((row) => row.playerId).sort((a, b) => a - b) };
    const poor = roster.ruby[0];
    const original = (await status()).players.find((player) => player.id === poor.id).tokens;
    await post("/api/admin/players/chips", admin, { playerId: poor.id, tokens: "4.9999" });
    const blocked = total(await status());
    await move("melodia", "settle", payload, 409);
    assert.equal(total(await status()), blocked);
    await post("/api/admin/players/chips", admin, { playerId: poor.id, tokens: original });
    const before = await status();
    await move("melodia", "settle", payload);
    const after = await status();
    assert.equal(total(after), total(before));
    assert.equal(after.melodia.reward.pool, "75.0000");
    assert.equal(balance(after, roster.royal[0]) - balance(before, roster.royal[0]), 125000n);
    assert.equal(balance(after, poor) - balance(before, poor), -50000n);
    await move("melodia", "settle", payload, 409);
    await move("melodia", "complete", { songId });
  });

  await t.test("Najdzielniejszy zawodnik i Szczęśliwa szóstka – niezależny postęp, korekty i wypłaty", async () => {
    const gold = (action, payload, options) => command("gold-challenge", "goldChallenge", action, payload, options);
    const six = (action, payload, options) => command("gold-challenge", "goldSix", action, payload, options);
    await setSegment("gold-six");
    const unplayed = await status();
    assert.equal(unplayed.goldChallenge.stage, "intro");
    assert.equal(unplayed.goldSix.stage, "six-intro");
    await gold("teams", { teams }, { expected: 409 });
    await six("number-open");
    const voting = (await status()).goldSix;
    await setSegment("gold-challenge");
    const bettor = roster.emerald[0];
    await six("number-vote", { number: 1 }, { cookie: bettor.cookie, expected: 409 });
    await gold("teams", { teams });
    for (const team of teams) {
      await gold("nominate", { playerId: roster[team][0].id }, { cookie: roster[team][1].cookie });
      await gold("representative", { playerId: roster[team][0].id });
    }
    await gold("prepare");
    const before = await status();
    await gold("start");
    const during = await status();
    assertPointChanges(before, during);
    assert.equal(total(during) + 2100000n, total(before));
    assert.equal(balance(before, roster.royal[0]) - balance(during, roster.royal[0]), 100000n);
    await gold("start", {}, { expected: 409 });
    await gold("winner", { playerId: roster.royal[0].id });
    const first = await status();
    assertPointChanges(before, first, { royal: 1 });
    assert.equal(total(first), total(before));
    assert.equal(balance(first, roster.royal[0]) - balance(before, roster.royal[0]), 250000n);
    await gold("winner", { playerId: roster.royal[0].id }, { expected: 409 });
    await gold("correct-winner", { playerId: roster.ruby[0].id }, { revision: first.goldChallenge.revision });
    await gold("correct-winner", { playerId: roster.royal[0].id }, { revision: first.goldChallenge.revision, expected: 409 });
    const correctedFirst = await status();
    assertPointChanges(before, correctedFirst, { ruby: 1 });
    assert.deepEqual(correctedFirst.players, first.players);
    assert.deepEqual(correctedFirst.goldSix, voting);
    await setSegment("gold-six");
    await six("number-vote", { number: 1 }, { cookie: bettor.cookie });
    await six("number-vote", { number: 2 }, { cookie: bettor.cookie, expected: 409 });
    assert.equal((await status()).goldSix.adminNumbers.counts, undefined);
    await six("number-close");
    await six("number-confirm", { number: 6 });
    assertPointChanges(correctedFirst, await status());
    const publicState = (await status(bettor.cookie)).goldSix;
    assert.equal(publicState.adminNumbers, undefined);
    assert.equal(publicState.sixPendingNumber, undefined);
    await six("number-settle");
    assert.ok((await status()).goldSix.sixResult.void);
    assert.equal(total(await status()), total(before));
    assertPointChanges(correctedFirst, await status());
    await six("correct-number", { number: 1 });
    assertPointChanges(correctedFirst, await status(), { emerald: 5 });
    assert.deepEqual((await status()).players, first.players);
    await six("number-restart");
    assertPointChanges(correctedFirst, await status());
    for (const [index, player] of roster.emerald.entries()) await six("number-vote", { number: index < 3 ? 4 : 1 }, { cookie: player.cookie });
    await six("number-vote", { number: 4 }, { cookie: roster.ruby[0].cookie });
    await six("number-vote", { number: 1 }, { cookie: roster.onyx[0].cookie });
    await six("number-close");
    await six("number-vote", { number: 4 }, { cookie: roster.onyx[1].cookie, expected: 409 });
    await six("number-confirm", { number: 4 });
    const pending = await status();
    assertPointChanges(correctedFirst, pending);
    await six("number-settle", {}, { revision: pending.goldSix.revision });
    const after = await status();
    assertPointChanges(correctedFirst, after, { emerald: 15, ruby: 5 });
    assert.equal(total(after), total(before));
    assert.equal(after.goldSix.sixResult.correct, 4);
    assert.equal(after.goldSix.sixResult.incorrect, 3);
    assert.equal(balance(after, bettor) - balance(first, bettor), 75000n);
    assert.equal(balance(after, roster.ruby[0]) - balance(first, roster.ruby[0]), 75000n);
    assert.equal(balance(after, roster.emerald[4]) - balance(first, roster.emerald[4]), -100000n);
    await six("number-settle", {}, { revision: pending.goldSix.revision, expected: 409 });
    await six("complete");
    await setSegment("gold-challenge");
    assert.deepEqual((await status()).goldChallenge, correctedFirst.goldChallenge);
    await setSegment("gold-six");
    assert.equal((await status()).goldSix.stage, "completed");
    const rejoined = cookieOf(await post("/api/auth/register", undefined, { nickname: bettor.nickname, teamId: bettor.teamId }));
    assert.deepEqual((await status(rejoined)).teamScores, after.teamScores);
    assert.deepEqual((await status(roster.ruby[0].cookie)).teamScores, after.teamScores);
    await six("correct-number", { number: 1 });
    const correctedNumber = await status(rejoined);
    assertPointChanges(correctedFirst, correctedNumber, { emerald: 10, onyx: 5 });
    assert.deepEqual(correctedNumber.players, after.players);
    await six("correct-number", { number: 6 });
    assertPointChanges(correctedFirst, await status());
    assert.deepEqual((await status()).players, after.players);
  });

  await t.test("1 z 10 – bank i zgodność zapisanej gry indywidualnej", async () => {
    await setSegment("one-z-ten");
    const path = "public/1z10/1_z_10_pytania_104.json";
    const source = await readFile(path);
    const canonical = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(source));
    const queryBank = async (search = "") => (await request("/api/segment/one-z-ten" + search, { cookie: admin })).json();
    const bank = await queryBank();
    assert.equal(bank.path, path);
    assert.equal(bank.count, 104);
    assert.equal(bank.version, createHash("sha256").update(source).digest("hex"));
    const ids = "1,61,62,63,64,65,66,67,101,102,103,104,68,69,70,71,72,73,95,96,75,76,77,78,79,80,81,82,83,98,91,3,4,14,84,87,89,16,17,18,19,21,22,23,24,37,42,43,48,58,60,28,29,32,34,35,36,106,107,108,109,110,111,112,113,114,115,116,117,118,119,120,121,122,123,124,125,126,127,128,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152".split(",").map(Number);
    assert.deepEqual(bank.items.map(({ id }) => id), ids);
    assert.equal(new Set(ids).size, 104);
    assert.deepEqual(bank.items.map(({ review, ...item }) => item), canonical.items);
    assert.equal(bank.categories.length, 18);
    assert.equal(bank.items.filter(({ answer }) => answer.trim()).length, 104);
    assert.deepEqual((await queryBank("?id=126")).items[0].notes, canonical.items.find(({ id }) => id === 126).notes);
    assert.equal((await queryBank("?q=Ferran%20Torres")).items[0].id, 58);
    assert.equal((await queryBank("?q=Artemis")).items[0].id, 137);
    assert.ok((await queryBank("?review=1")).items.some(({ id }) => id === 126));
    const polish = "Polski sport";
    assert.ok((await queryBank("?category=" + encodeURIComponent(polish))).items.every(({ category }) => category === polish));
    await request("/1z10/1_z_10_pytania_104.json", { status: 404 });
    for (const cookie of [observer, playerCookie]) await request("/api/segment/one-z-ten", { cookie, status: 403 });

    const seats = [roster.royal[0], roster.ruby[0], roster.emerald[0], roster.onyx[0], roster.royal[1],
      roster.ruby[1], roster.emerald[1], roster.onyx[1], roster.royal[2], roster.ruby[2]];
    const [a, opener, , , , , , b, c, eliminated] = seats;
    const correctBet = roster.emerald[2];
    const wrongBet = roster.onyx[2];
    const before = await status();
    const act = (action, data = {}, options) => command("one-z-ten", "quiz", action, data, options);
    const state = async (cookie) => (await status(cookie)).quiz;
    const buzz = async (cookie, options = {}) => {
      const current = await state();
      return act("buzz", { windowId: options.windowId ?? current.buzzerWindowId }, { cookie, revision: options.revision });
    };
    const submitted = seats.map(({ id }) => id);
    await act("configure", { playerIds: submitted }, { expected: 400 });
    // Load the format written by the previous version so existing games can run to completion.
    const member = ({ id, nickname, teamId }) => ({ id, nickname, teamId });
    await fixtureQuery("UPDATE game_state SET quiz_state = $1::JSONB WHERE id = 1", [JSON.stringify({
      runId: randomUUID(), sourceVersion: bank.version, queue: [...ids].reverse(), used: [], extra: [],
      roster: before.players.map(member).sort((left, right) => left.id - right.id),
      settings: { answer: 3, nominate: 3, buzz: 3 },
      play: {
        stage: "ready", step: null,
        contestants: seats.map((seat) => ({
          ...member(seat), lives: 5, correctFirst: 0, eliminated: false, finalist: false, buzzerCorrect: 0, points: 0,
        })),
        firstCount: 0, finalCount: 0, firstNomination: true, controller: null, controlHistory: [],
        nextRespondent: null, nextMode: "first", turn: null, timer: null, survivalWinner: null, winnerOptions: [], winner: null,
      },
      undo: null,
    })]);
    assert.deepEqual((await state()).contestants.map(({ id, lives }) => [id, lives]), submitted.map((id) => [id, 5]));
    const [{ queue }] = await fixtureQuery("SELECT quiz_state->'queue' AS queue FROM game_state WHERE id = 1");
    assert.deepEqual([...queue].sort((a, b) => a - b), [...ids].sort((a, b) => a - b));
    assert.notDeepEqual(queue, ids);
    assert.equal((await state(observer)).queue, undefined);
    const runId = (await state()).runId;
    await act("open-betting");
    await act("bet", { runId, target: a.id }, { cookie: observer, expected: 403 });
    await act("bet", { runId, target: a.id }, { cookie: admin, expected: 403 });
    await act("bet", { runId, target: a.id }, { cookie: b.cookie, expected: 409 });
    const bets = await Promise.all([
      act("bet", { runId, target: a.id }, { cookie: correctBet.cookie, expected: [200, 409] }),
      act("bet", { runId, target: a.id }, { cookie: correctBet.cookie, expected: [200, 409] }),
    ]);
    assert.deepEqual(bets.map(({ status }) => status).sort(), [200, 409]);
    await act("bet", { runId, target: b.id }, { cookie: wrongBet.cookie });
    assert.equal((await state(observer)).bet, null);
    assert.equal(total(await status()) + 80000n, total(before));
    await act("close-betting");
    await act("start");
    await act("open-betting", {}, { expected: 409 });
    const used = new Set();
    const draw = async (respondent) => {
      await act("show");
      const quiz = await state();
      const { id } = quiz.question;
      assert.ok(!used.has(id), "Pytanie nie może wrócić do kolejki");
      if (used.size < queue.length) assert.equal(id, queue[used.size]);
      used.add(id);
      if (respondent !== undefined) assert.equal(quiz.respondent, respondent);
      return quiz;
    };
    const judge = (verdict) => act("judge", { verdict });
    const nominate = (playerId) => act("nominate", { playerId });
    const advance = () => act("advance");
    const answer = async (id, verdict) => { await draw(id); await judge(verdict); await advance(); };

    for (let index = 0; index < 20; index++) {
      const current = seats[index % 10];
      const shown = await draw(current.id);
      if (index === 0) {
        const [publicQuiz, tv] = await Promise.all([state(a.cookie), state(observer)]);
        assert.deepEqual(publicQuiz.question, tv.question);
        for (const visible of [publicQuiz, tv]) {
          assert.equal(visible.admin, undefined);
          assert.equal(visible.question.revealedAnswer, undefined);
          assert.deepEqual(Object.keys(visible.question).sort(), ["category", "id", "question"]);
        }
        const html = await (await request("/obserwator", { cookie: observer })).text();
        assert.equal((html.match(/aria-label="Szanse 5 z 5"/g) ?? []).length, 10);
        assert.doesNotMatch(html, /Prowadzenie gry|ZGŁASZAM SIĘ|Odsłoń odpowiedź/);
        await act("timer-settings", { response: 8, nomination: 7, buzzer: 6 });
        await act("start-timer");
        const timer = (await state()).timer;
        assert.equal(timer.kind, "answer");
        assert.ok(timer.endsAt > Date.now());
        await act("stop-timer");
        await judge("timeout");
        assert.equal((await state()).contestants[0].lives, 4);
        await act("reveal");
        assert.equal((await state(observer)).question.revealedAnswer, shown.admin.answer);
        await act("undo");
        assert.equal((await state()).contestants[0].lives, 5);
        assert.equal((await state()).firstCount, 0);
        const rejoin = await post("/api/auth/register", undefined, { nickname: a.nickname, teamId: "onyx" });
        assert.equal((await state(cookieOf(rejoin))).question.id, shown.question.id);
      }
      await judge(current.id === eliminated.id || index === 0 ? "wrong" : "correct");
      if (index === 18) assert.equal((await state()).stage, "first");
      await advance();
    }
    const second = await state();
    assert.equal(second.firstCount, 20);
    assert.equal(second.stage, "second");
    assert.deepEqual(second.contestants.map(({ lives }) => lives), [4, 5, 5, 5, 5, 5, 5, 5, 5, 3]);
    assert.ok(second.contestants[9].eliminated);
    assert.equal(second.respondent, a.id);
    await answer(a.id, "wrong");
    await answer(opener.id, "correct");
    assert.deepEqual((await state()).nominations, submitted.slice(5, 9));
    await act("nominate", { playerId: seats[2].id }, { expected: 409 });
    await nominate(b.id);
    await answer(b.id, "wrong");
    assert.equal((await state()).controller, opener.id);
    await nominate(a.id);
    await answer(a.id, "correct");
    await act("start-timer");
    assert.equal((await state()).timer.kind, "nominate");
    await act("nomination-timeout");
    assert.equal((await state()).controller, opener.id);
    await nominate(a.id);
    await answer(a.id, "correct");

    for (const target of seats.slice(1, 7)) {
      let lives = (await state()).contestants.find(({ id }) => id === target.id).lives;
      while (lives > 0) {
        if (target === seats[6] && lives === 1) {
          while ((await state()).admin.remaining > 40) {
            const controller = (await state()).controller;
            const respondent = controller === a.id ? b : a;
            await nominate(respondent.id);
            await answer(respondent.id, "correct");
          }
        }
        await nominate(target.id);
        await draw(target.id);
        await judge("wrong");
        lives--;
        const contestant = (await state()).contestants.find(({ id }) => id === target.id);
        assert.equal(contestant.lives, lives);
        assert.equal(contestant.eliminated, lives === 0);
        if (target === seats[6] && lives === 0) break;
        await advance();
      }
    }
    const carried = (await state()).contestants.filter(({ eliminated }) => !eliminated);
    assert.deepEqual(carried.map(({ id }) => id), [a.id, b.id, c.id]);
    await advance();
    const final = await state();
    assert.equal(final.stage, "third");
    assert.deepEqual(final.contestants.filter(({ finalist }) => finalist).map(({ id, lives, points }) => [id, lives, points]),
      carried.map(({ id, lives }) => [id, 5, lives]));

    await draw();
    await act("open-buzz");
    await act("start-timer");
    assert.equal((await state()).timer.kind, "buzz");
    const lifeBeforeRace = (await state()).contestants.find(({ id }) => id === a.id).lives;
    await act("stop-buzz");
    await act("no-buzz");
    await advance();
    assert.equal((await state()).contestants.find(({ id }) => id === a.id).lives, lifeBeforeRace);

    await draw();
    await act("open-buzz");
    const { revision, buzzerWindowId: windowId } = await state();
    await act("start-timer");
    assert.notEqual((await state()).revision, revision);
    assert.ok((await state(a.cookie)).mayBuzz);
    const phone = browser ? await browserPage(a.cookie, { width: 390, height: 844 }, "/lobby?widok=segment") : null;
    const finalTv = browser ? await browserPage(observer, { width: 1920, height: 1080 }, "/obserwator") : null;
    if (phone && finalTv) {
      const buzzButton = phone.getByRole("button", { name: "ZGŁASZAM SIĘ" });
      await buzzButton.waitFor({ state: "visible" });
      assert.ok((await buzzButton.boundingBox()).height >= 44);
      const lights = finalTv.getByRole("img", { name: "Szanse 5 z 5" });
      assert.equal(await lights.count(), 3);
      assert.equal(await finalTv.getByRole("list", { name: "Stanowiska zawodników" }).getByRole("listitem").count(), 10);
      assert.equal(await finalTv.getByRole("button", { name: "ZGŁASZAM SIĘ" }).count(), 0);
      assert.ok(await finalTv.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    }
    await buzz(seats[1].cookie, { windowId, revision });
    assert.equal((await state()).step, "buzz");
    const buzzes = await Promise.all([buzz(a.cookie, { windowId, revision }), buzz(b.cookie, { windowId, revision })]);
    assert.equal((await Promise.all(buzzes.map((res) => res.json()))).filter(({ accepted }) => accepted).length, 1);
    if (phone && finalTv) {
      await phone.getByRole("button", { name: "ZGŁASZAM SIĘ" }).waitFor({ state: "hidden" });
      await Promise.all([phone.context().close(), finalTv.context().close()]);
    }
    const firstBuzz = (await state(observer)).buzzerWinner;
    assert.ok([a.id, b.id].includes(firstBuzz));
    await judge("wrong");
    assert.equal((await state()).contestants.find(({ id }) => id === firstBuzz).lives, 4);
    await act("undo");
    assert.equal((await state()).contestants.find(({ id }) => id === firstBuzz).lives, 5);
    await judge("correct");
    assert.equal((await state()).contestants.find(({ id }) => id === firstBuzz).points,
      carried.find(({ id }) => id === firstBuzz).lives + 10);
    await advance();
    while ((await state()).controller === null) {
      await draw();
      await act("open-buzz");
      await buzz(a.cookie);
      await judge("correct");
      await advance();
    }
    assert.equal((await state()).controller, a.id);
    assert.equal((await state()).contestants[0].buzzerCorrect, 3);
    const aBeforeSelf = (await state()).contestants[0].points;
    await act("self");
    await answer(a.id, "correct");
    assert.equal((await state()).contestants[0].points, aBeforeSelf + 20);
    await nominate(b.id);
    await answer(b.id, "wrong");
    assert.equal((await state()).controller, a.id);
    await nominate(b.id);
    await answer(b.id, "correct");
    assert.equal((await state()).controller, b.id);
    await act("self");
    const self = await draw(b.id);
    await judge("wrong");
    await act("open-buzz");
    assert.equal((await state(b.cookie)).mayBuzz, true);
    await buzz(a.cookie);
    assert.equal((await state()).question.id, self.question.id);
    await judge("correct");
    await advance();
    assert.equal((await state()).controller, a.id);

    while ((await state()).finalCount < 39) {
      await act("self");
      await answer(a.id, "correct");
    }
    assert.equal((await state()).admin.remaining, 0);
    await act("self");
    await act("show", {}, { expected: 409 });
    await act("add-questions", { items: [canonical.items[0]] }, { expected: 409 });
    const extra = { id: 90001, category: "Próba", question: "Pytanie z dodatkowej puli testowej?", answer: "Odpowiedź testowa" };
    await act("add-questions", { items: [extra] }, { cookie: a.cookie, expected: 403 });
    await act("add-questions", { items: [extra] });
    assert.equal((await draw(a.id)).question.id, extra.id);
    await judge("correct");
    const last = await state();
    assert.equal(last.finalCount, 40);
    await advance();
    const result = await state();
    assert.equal(result.stage, "result");
    assert.deepEqual(result.winnerOptions, [a.id]);
    for (const contestant of result.contestants.filter(({ finalist }) => finalist)) {
      assert.equal(contestant.points, last.contestants.find(({ id }) => id === contestant.id).points + 10 * contestant.lives);
    }
    const [{ seen }] = await fixtureQuery("SELECT quiz_state->'used' AS seen FROM game_state WHERE id = 1");
    assert.deepEqual(seen, [...used]);
    await act("show", {}, { expected: 409 });
    await act("confirm", { playerId: b.id }, { expected: 409 });
    await act("confirm", { playerId: a.id });
    await act("confirm", { playerId: a.id }, { expected: 409 });
    const confirmed = await status();
    assertPointChanges(before, confirmed, { royal: 1 });

    const setBalance = (player, tokens) => post("/api/admin/players/chips", admin, { playerId: player.id, tokens });
    const oldTokens = confirmed.players.find(({ id }) => id === opener.id).tokens;
    await setBalance(opener, "0");
    const unfunded = await status();
    await act("settle", {}, { expected: 409 });
    assert.deepEqual((await status()).players, unfunded.players);
    await setBalance(opener, oldTokens);
    const settleRevision = (await state()).revision;
    const settlements = await Promise.all([act("settle", {}, { expected: [200, 409], revision: settleRevision }),
      act("settle", {}, { expected: [200, 409], revision: settleRevision })]);
    assert.deepEqual(settlements.map(({ status }) => status).sort(), [200, 409]);
    const settled = await status(correctBet.cookie);
    assert.equal(settled.quiz.stage, "settled");
    assert.equal(settled.quiz.winner, a.id);
    assert.equal(units(settled.quiz.bet.payout), 80000n);
    assert.equal(balance(settled, correctBet) - balance(before, correctBet), 40000n);
    assert.equal(balance(settled, wrongBet) - balance(before, wrongBet), -40000n);
    const recipients = before.players.filter(({ teamId }) => teamId === a.teamId).sort((left, right) => left.id - right.id);
    const funding = new Map(seats.slice(1).map(({ id }, index) => [id, index < 4 ? 4445n : 4444n]));
    for (const player of before.players.filter(({ id }) => id !== correctBet.id && id !== wrongBet.id)) {
      const recipient = recipients.findIndex(({ id }) => id === player.id);
      const count = BigInt(recipients.length);
      const incoming = recipient < 0 ? 0n : 40000n / count + (BigInt(recipient) < 40000n % count ? 1n : 0n);
      assert.equal(balance(settled, player) - balance(before, player), incoming - (funding.get(player.id) ?? 0n), player.nickname);
    }
    assertPointChanges(before, settled, { royal: 1 });
    assert.equal(total(settled), total(before));
    await setSegment("finale");
    await setSegment("one-z-ten");
    assert.equal((await state(observer)).winner, a.id);
    assert.ok((await (await request("/obserwator", { cookie: observer })).text()).includes(a.nickname));
  });

  await t.test("1 z 10 – cztery drużyny, kolejność odpadania i nagrody", async () => {
    await post("/api/admin/game/reset", admin);
    await post("/api/game/start", admin);
    await setSegment("one-z-ten");
    const act = (action, data = {}, options) => command("one-z-ten", "quiz", action, data, options);
    const state = async (cookie) => (await status(cookie)).quiz;
    const before = await status();
    const teamIds = ["ruby", "royal", "emerald", "onyx"];
    assert.equal(before.quiz.mode, "teams");
    assert.equal(before.quiz.stage, "setup");
    await act("configure", { teamIds: ["ruby", "royal"] }, { expected: 400 });
    await act("configure", { teamIds: ["ruby", "royal", "onyx"] }, { expected: 400 });
    await act("configure", { teamIds: ["ruby", "royal", "emerald", "emerald"] }, { expected: 400 });
    await act("configure", { teamIds: ["ruby", "royal", "emerald", "unknown"] }, { expected: 400 });
    await act("configure", { teamIds }, { cookie: playerCookie, expected: 403 });
    await act("configure", { teamIds }, { cookie: observer, expected: 403 });
    if (browser) {
      const page = await browserPage(admin, { width: 1280, height: 900 }, "/admin");
      const submit = page.getByRole("button", { name: "Zatwierdź drużyny" });
      assert.ok(await submit.isDisabled());
      await page.getByLabel("Drużyna rozpoczynająca").selectOption("ruby");
      page.once("dialog", (dialog) => dialog.accept());
      const saved = page.waitForResponse((response) => response.url().endsWith("/api/segment/one-z-ten"));
      await submit.click();
      assert.equal((await saved).status(), 200);
      const board = page.getByRole("list", { name: "Drużyny w grze" });
      await board.getByText("Królowie Blefu", { exact: true }).waitFor();
      assert.equal(await board.getByText("5 z 5 żyć", { exact: true }).count(), 4);
      assert.equal(await page.getByRole("button", { name: "Otwórz zakłady" }).count(), 0);
      await page.context().close();
    } else {
      await act("configure", { teamIds });
    }
    const ready = await state();
    assert.deepEqual(ready.teams, teamIds.map((id) => ({ id, lives: 5 })));
    await act("open-betting", {}, { expected: 409 });
    await act("bet", { runId: ready.runId, teamId: "ruby" }, { cookie: playerCookie, expected: 409 });
    await act("start");

    const turns = [...Array.from({ length: 5 }, () => teamIds).flat(), "ruby", "emerald"];
    for (const [index, teamId] of turns.entries()) {
      await act("show");
      const question = await state();
      assert.equal(question.respondingTeamId, teamId);
      if (index === 0 || index === 4) {
        for (const cookie of [playerCookie, observer]) {
          const visible = await state(cookie);
          assert.deepEqual(visible.question, question.question);
          assert.equal(visible.question.revealedAnswer, undefined);
          assert.equal(visible.admin, undefined);
        }
      }
      const verdict = teamId === "ruby" || index === 2 ? "correct" : index === 19 ? "timeout" : "wrong";
      await act("judge", { verdict });
      if (index === 0) {
        await act("reveal");
        assert.equal((await state(observer)).question.revealedAnswer, question.admin.answer);
      }
      if (index === 17) {
        await act("undo");
        assert.deepEqual((await state()).teams[1], { id: "royal", lives: 1 });
        await act("judge", { verdict });
      }
      await act("advance");
      if (index === 17) {
        assert.equal((await state()).stage, "live");
        assert.deepEqual((await state()).teams[1], { id: "royal", lives: 0, place: 4 });
      }
    }

    assert.equal((await state()).stage, "result");
    await act("confirm", { teamId: "emerald" }, { expected: 409 });
    await act("confirm", { teamId: "ruby" });
    const confirmed = await status(observer);
    assert.deepEqual(confirmed.quiz.teams.map(({ place }) => place), [1, 4, 2, 3]);
    assertPointChanges(before, confirmed, { ruby: 1 });
    assert.equal(total(confirmed), total(before));
    await act("settle", {}, { cookie: playerCookie, expected: 403 });
    await act("settle", {}, { cookie: observer, expected: 403 });
    await setSegment("the-floor");
    await act("settle", {}, { expected: 409 });
    await setSegment("one-z-ten");
    const winner = before.players.find(({ teamId }) => teamId === "ruby");
    const setWinnerBalance = (tokens) => post("/api/admin/players/chips", admin, { playerId: winner.id, tokens });
    await setWinnerBalance("9999999999999999.9999");
    const fullBalances = await status();
    await act("settle", {}, { expected: 409 });
    assert.deepEqual((await status()).players, fullBalances.players);
    assert.equal((await state()).stage, "confirmed");
    await setWinnerBalance(winner.tokens);
    const revision = (await state()).revision;
    const settlements = await Promise.all([
      act("settle", {}, { expected: [200, 409], revision }),
      act("settle", {}, { expected: [200, 409], revision }),
    ]);
    assert.deepEqual(settlements.map(({ status }) => status).sort(), [200, 409]);
    await act("settle", {}, { expected: 409 });
    const settled = await status(observer);
    assert.equal(settled.quiz.stage, "settled");
    assert.deepEqual(settled.quiz.teams, confirmed.quiz.teams);
    let rewardTotal = 0n;
    const expectedTransfers = [];
    for (const player of before.players) {
      const reward = player.teamId === "ruby" ? 150000n : player.teamId === "emerald" ? 70000n : 0n;
      assert.equal(balance(settled, player) - balance(before, player), reward, player.nickname);
      if (reward > 0) expectedTransfers.push({ player_id: String(player.id), delta: (reward / 10000n).toString() + ".0000" });
      rewardTotal += reward;
    }
    const transfers = await fixtureQuery("SELECT player_id::TEXT, delta::TEXT FROM quiz_chip_transfers q WHERE run_id = $1 ORDER BY q.player_id", [ready.runId]);
    assert.deepEqual(transfers, expectedTransfers.sort((left, right) => Number(left.player_id) - Number(right.player_id)));
    assert.equal(total(settled) - total(before), rewardTotal);
    assertPointChanges(before, settled, { ruby: 1 });
    const tv = (await (await request("/obserwator", { cookie: observer })).text()).replaceAll("<!-- -->", "");
    assert.match(tv, /Nagrody wypłacone/);
    assert.match(tv, /1\. miejsce · \+15 żetonów na gracza/);
    assert.match(tv, /2\. miejsce · Ruletkowi Rozbójnicy · \+7 żetonów na gracza/);
    if (browser) {
      for (const width of [390, 1280]) {
        const page = await browserPage(observer, { width, height: 900 }, "/obserwator");
        const board = page.getByRole("list", { name: "Drużyny w grze" });
        const cards = await board.getByRole("listitem").all();
        const boxes = await Promise.all(cards.map((card) => card.boundingBox()));
        assert.equal(boxes.length, 4);
        assert.equal(new Set(boxes.map(({ y }) => y)).size, width < 1000 ? 2 : 1);
        assert.ok(boxes.every(({ x, width: cardWidth }) => x >= 0 && x + cardWidth <= width));
        await page.context().close();
      }
    }
  });

  await t.test("1 z 10 – zgodność zapisanego pojedynku dwóch drużyn", async () => {
    await post("/api/admin/game/reset", admin);
    await post("/api/game/start", admin);
    await setSegment("one-z-ten");
    const act = (action, data = {}, options) => command("one-z-ten", "quiz", action, data, options);
    const state = async (cookie) => (await status(cookie)).quiz;
    const before = await status();
    await act("configure", { teamIds: ["ruby", "royal", "emerald", "onyx"] });
    await fixtureQuery("UPDATE game_state SET quiz_state = quiz_state #- '{play,teams,3}' #- '{play,teams,2}' WHERE id = 1");
    const ready = await state();
    assert.deepEqual(ready.teams, [{ id: "ruby", lives: 5 }, { id: "royal", lives: 5 }]);
    const [{ queue }] = await fixtureQuery("SELECT quiz_state->'queue' AS queue FROM game_state WHERE id = 1");
    assert.equal(queue.length, 104);
    assert.equal(new Set(queue).size, queue.length);
    const { runId } = ready;
    await act("configure", { teamIds: ["royal", "ruby", "emerald", "onyx"] }, { expected: 409 });
    await act("show", {}, { expected: 409 });
    await act("open-betting");
    const correctBet = roster.emerald[0];
    const wrongBet = roster.onyx[0];
    assert.equal((await state(roster.ruby[1].cookie)).mayBet, false);
    assert.equal((await state(correctBet.cookie)).mayBet, true);
    assert.equal((await state(observer)).mayBet, false);
    await act("bet", { runId, teamId: "ruby" }, { cookie: roster.ruby[1].cookie, expected: 409 });
    await act("bet", { runId, teamId: "onyx" }, { cookie: correctBet.cookie, expected: 409 });
    await act("bet", { runId, target: roster.ruby[0].id }, { cookie: correctBet.cookie, expected: 409 });
    await act("bet", { runId, teamId: "ruby" }, { cookie: correctBet.cookie });
    await act("bet", { runId, teamId: "ruby" }, { cookie: correctBet.cookie, expected: 409 });
    await act("bet", { runId, teamId: "royal" }, { cookie: wrongBet.cookie });
    assert.equal((await state(observer)).bet, null);
    assert.equal((await state(correctBet.cookie)).bet.target, "ruby");
    assert.equal(total(await status()) + 80000n, total(before));
    await act("start");
    await act("bet", { runId, teamId: "ruby" }, { cookie: roster.emerald[1].cookie, expected: 409 });
    await act("answer-time", { response: 8 });

    for (let index = 0; index < 10; index++) {
      await act("show");
      const question = await state();
      assert.equal(question.question.id, queue[index]);
      assert.equal(question.respondingTeamId, index % 2 === 0 ? "ruby" : "royal");
      if (index === 0) {
        if (browser) {
          const page = await browserPage(observer, { width: 390, height: 844 }, "/obserwator");
          const board = page.getByRole("region", { name: "1 z 10 – podsumowanie 2026 roku" });
          await board.getByText("Odpowiada drużyna Królowie Blefu", { exact: true }).waitFor();
          await board.getByRole("heading", { name: question.question.question, exact: true }).waitFor();
          const [first, second] = await board.getByRole("listitem").all();
          const boxes = await Promise.all([first.boundingBox(), second.boundingBox()]);
          assert.equal(boxes[0].y, boxes[1].y, "Obie drużyny są widoczne obok siebie na telefonie");
          assert.ok(boxes[1].x + boxes[1].width <= 390);
          await page.context().close();
        }
        await act("start-timer");
        const timed = await state(correctBet.cookie);
        assert.equal(timed.timer.kind, "answer");
        assert.ok(timed.timer.endsAt > timed.serverTime);
        for (const cookie of [playerCookie, observer]) {
          const visible = await state(cookie);
          assert.deepEqual(visible.question, question.question);
          assert.equal(visible.question.revealedAnswer, undefined);
          assert.equal(visible.admin, undefined);
          assert.equal(visible.queue, undefined);
        }
        await act("reveal", {}, { expected: 409 });
        await act("judge", { verdict: "wrong" });
        assert.equal((await state()).teams[0].lives, 4);
        await act("reveal");
        assert.equal((await state(observer)).question.revealedAnswer, question.admin.answer);
        await act("undo");
        const undone = await state(observer);
        assert.equal(undone.teams[0].lives, 5);
        assert.equal(undone.step, "answer");
        assert.equal(undone.question.revealedAnswer, question.admin.answer);
      }
      const verdict = index % 2 === 0 ? "correct" : index === 1 ? "timeout" : "wrong";
      await act("judge", { verdict });
      await act("judge", { verdict }, { expected: 409 });
      const judged = await state();
      assert.equal(judged.timer, null);
      assert.deepEqual(judged.teams.map(({ lives }) => lives), [5, 5 - Math.ceil(index / 2)]);
      await act("advance");
    }

    assert.equal((await state()).stage, "result");
    await act("confirm", { teamId: "royal" }, { expected: 409 });
    await act("confirm", { teamId: "ruby" });
    assertPointChanges(before, await status(), { ruby: 1 });
    await setSegment("the-floor");
    await act("settle", {}, { expected: 409 });
    await setSegment("one-z-ten");
    const confirmed = await state(observer);
    assert.equal(confirmed.winnerTeamId, "ruby");
    const tv = (await (await request("/obserwator", { cookie: observer })).text()).replaceAll("<!-- -->", "");
    assert.match(tv, /Drużyny w pojedynku/);
    assert.match(tv, /0 z 5 żyć/);
    assert.match(tv, /Wygrywa<\/p><h2>Królowie Blefu/);
    const payer = before.players.find(({ teamId }) => teamId === "royal");
    const setPayerBalance = (tokens) => post("/api/admin/players/chips", admin, { playerId: payer.id, tokens });
    await setPayerBalance("0");
    const unfunded = await status();
    await act("settle", {}, { expected: 409 });
    assert.deepEqual((await status()).players, unfunded.players);
    assert.equal((await state()).stage, "confirmed");
    await setPayerBalance(payer.tokens);
    const settleRevision = (await state()).revision;
    const settlements = await Promise.all([act("settle", {}, { expected: [200, 409], revision: settleRevision }),
      act("settle", {}, { expected: [200, 409], revision: settleRevision })]);
    assert.deepEqual(settlements.map(({ status }) => status).sort(), [200, 409]);
    const settled = await status(correctBet.cookie);
    assert.equal(settled.quiz.stage, "settled");
    assert.equal(units(settled.quiz.bet.payout), 80000n);
    assert.equal((await state(wrongBet.cookie)).bet.result, "lost");
    assert.equal(balance(settled, correctBet) - balance(before, correctBet), 40000n);
    assert.equal(balance(settled, wrongBet) - balance(before, wrongBet), -40000n);
    for (const [team, sign] of [["royal", -1n], ["ruby", 1n]]) {
      const members = before.players.filter(({ teamId }) => teamId === team).sort((left, right) => left.id - right.id);
      const count = BigInt(members.length);
      for (const [index, player] of members.entries()) {
        const share = 40000n / count + (BigInt(index) < 40000n % count ? 1n : 0n);
        assert.equal(balance(settled, player) - balance(before, player), sign * share, player.nickname);
      }
    }
    assert.equal(total(settled), total(before));
    assertPointChanges(before, settled, { ruby: 1 });
    assert.equal((await state(observer)).stage, "settled");
  });

  await t.test("Pełny reset usuwa punkty i pozwala rozpocząć niezależną grę", async () => {
    await post("/api/admin/game/reset", admin);
    const reset = await status();
    assert.equal(reset.goldChallenge.stage, "intro");
    assert.equal(reset.goldSix.stage, "six-intro");
    assert.ok(reset.teamScores.every((team) => team.points === 0));
    assert.ok(reset.players.every((player) => units(player.tokens) === 1000000n));
    await post("/api/game/start", admin);
    await setSegment("solenizant");
    await move("solenizant", "start");
    await move("solenizant", "scoring", { questionIndex: 0 });
    await move("solenizant", "score", { questionIndex: 0, teamIds: ["royal", "ruby"] });
  });

  await t.test("FINAŁ – sześć pytań, punkty i jednokrotna nagroda z transferów", async () => {
    await setSegment("finale");
    const finale = (action, payload, options) => command("finale", "finale", action, payload, options);
    const original = await status();
    const questions = [
      ["Ile procent kobiet w wieku produkcyjnym (tj. 18–60 lat) nie pracuje?", "20,3%"],
      ["Ilu Polaków nosi nazwisko Plewka?", "1483"],
      ["Ilu Polaków zginęło podczas II wojny światowej?", "5,9 mln"],
      ["Ile lat średnio trwa małżeństwo przed rozwodem?", "15 lat"],
      ["Jaki procent Polaków w wieku 18–44 lat uważa, że to mężczyzna powinien płacić za kobietę na randce?", "61%"],
      ["Ile razy łącznie odwiedzono polskie kina w 2025 roku?", "49,7 miliona razy"],
    ];
    assert.equal(original.finale.questionCount, 6);
    await finale("confirm-finalists", { teams: ["royal", "ruby"] });
    await finale("start");
    for (const [index, score] of [10, 3, 0, 5, 4, 4].entries()) {
      const teamId = index % 2 ? "ruby" : "royal";
      const current = await status();
      const question = current.finale.question;
      assert.equal(question.number, index + 1);
      assert.deepEqual([question.text, question.adminAnswer], questions[index]);
      if (index === 4) {
        const page = await request("/obserwator", { cookie: observer });
        assert.match((await page.text()).replaceAll("<!-- -->", ""), /Pytanie 5 z 6/);
        await finale("complete", {}, { expected: 409 });
        await finale("estimate", { value: "101" }, { expected: 409 });
      }
      if (index === 5) await finale("estimate", { value: "49700000,1" }, { expected: 409 });
      await finale("estimate", { value: ["10", "1450", "5900000", "16", "55", "49700000"][index] });
      await finale("direction", { value: "more" });
      assert.equal((await status(roster.onyx[0].cookie)).finale.question.answer, null);
      assert.equal((await status(observer)).finale.question.adminAnswer, undefined);
      await finale("reveal");
      const revealed = await status(observer);
      assert.equal(revealed.finale.question.answer, questions[index][1]);
      await finale("confirm-winner", { teamId }, { revision: revealed.finale.revision });
      await finale("confirm-winner", { teamId }, { revision: revealed.finale.revision, expected: 409 });
      assertPointChanges(revealed, await status(), { [teamId]: 1 });
      await finale("show-wheel");
      if (index === 5) assert.match(await (await request("/obserwator", { cookie: observer })).text(), /KOŁO FORTUNY/);
      await finale("next", {}, { expected: 409 });
      const before = await status();
      await finale("award", { round: index + 1, points: score }, { revision: before.finale.revision });
      await finale("award", { round: index + 1, points: score }, { revision: before.finale.revision, expected: 409 });
      const after = await status(roster.onyx[0].cookie);
      assert.equal(points(after, teamId) - points(before, teamId), score);
      assert.equal(after.finale.question.points, score);
      assert.equal(after.finale.chipReward, null);
      assert.deepEqual(after.players, original.players);
      if (index === 0) {
        await finale("award", { round: 1, points: 8 });
        assert.equal(points(await status(), teamId) - points(before, teamId), 8);
      }
      assert.deepEqual(after.finale.finalists.map(({ teamId }) => teamId), ["royal", "ruby"]);
      await finale("next");
    }
    const summary = await status();
    assert.equal(summary.finale.stage, "summary");
    assert.deepEqual(summary.finale.roundPoints, [8, 3, 0, 5, 4, 4]);
    assert.deepEqual(summary.finale.overallLeaders, ["royal", "ruby"]);
    assertPointChanges(original, summary, { royal: 15, ruby: 15 });
    await finale("complete", {}, { expected: 409 });
    await finale("overall-winner", { teamId: "ruby" });
    const removed = roster.emerald[3];
    await post("/api/admin/players/remove", admin, { playerId: removed.id });
    const ready = await status();
    await finale("complete", {}, { cookie: observer, expected: 403 });
    await finale("complete", {}, { cookie: roster.ruby[0].cookie, expected: 403 });
    assert.doesNotMatch(await (await request("/obserwator", { cookie: observer })).text(), /otrzymał.*żetony/);
    const poor = roster.emerald[0];
    const setBalance = (player, tokens) => post("/api/admin/players/chips", admin, { playerId: player.id, tokens });
    await setBalance(poor, "0.6665");
    const unfunded = await status();
    const blocked = await finale("complete", {}, { expected: 409 });
    assert.match((await blocked.json()).error, /za mało żetonów/);
    const unchanged = await status();
    assert.deepEqual(unchanged.players, unfunded.players);
    assert.deepEqual(unchanged.finale, unfunded.finale);
    await setBalance(poor, "100");

    const outcomes = await Promise.all([
      finale("complete", {}, { revision: ready.finale.revision, expected: [200, 409] }),
      finale("complete", {}, { revision: ready.finale.revision, expected: [200, 409] }),
    ]);
    assert.deepEqual(outcomes.map(({ status }) => status).sort(), [200, 409]);
    const complete = await status();
    assert.equal(complete.finale.stage, "completed");
    assert.equal(complete.finale.overallWinner, "ruby");
    assert.deepEqual(complete.finale.chipReward, { id: ready.finale.revision, perWinner: 2 });
    assert.equal(total(complete), total(ready));
    assertPointChanges(ready, complete);
    const winners = ready.players.filter(({ teamId }) => teamId === "ruby");
    const contributors = ready.players.filter(({ teamId }) => teamId !== "ruby").sort((a, b) => a.id - b.id);
    assert.equal(winners.length, 5);
    assert.equal(contributors.length, 15);
    for (const player of winners) assert.equal(balance(complete, player) - balance(ready, player), 20000n);
    for (const [index, player] of contributors.entries()) {
      assert.equal(balance(ready, player) - balance(complete, player), index < 10 ? 6667n : 6666n);
    }
    const [inactive] = await fixtureQuery("SELECT tokens::TEXT AS tokens FROM players WHERE id = $1", [removed.id]);
    assert.equal(units(inactive.tokens), 1000000n);
    assert.ok(complete.players.every((player) => units(player.tokens) >= 0n));
    await finale("complete", {}, { expected: 409 });
    for (const cookie of [roster.ruby[0].cookie, roster.onyx[0].cookie, observer]) {
      const page = await request(cookie === observer ? "/obserwator" : "/lobby?widok=segment", { cookie });
      const html = await page.text();
      assert.match(html, new RegExp(`ZWYCIĘZCY FINAŁU!</h1><p[^>]*>${teamNames.ruby}</p>.*Każdy zawodnik zwycięskiej drużyny otrzymał`));
      assertTeamNames(html, "Wyniki finału");
      const refreshed = await status(cookie);
      assert.deepEqual(refreshed.players, complete.players);
      assert.deepEqual(refreshed.finale, complete.finale);
    }

    const late = await register("onyx");
    const originalContributor = roster.onyx[0];
    await post("/api/admin/players/remove", admin, { playerId: originalContributor.id });
    const winningPlayer = roster.ruby[0];
    await setBalance(winningPlayer, "1.9999");
    const blockedRestart = await finale("restart", {}, { expected: 409 });
    assert.match((await blockedRestart.json()).error, /cofnąć wypłaty finałowej/);
    assert.deepEqual((await status()).finale, complete.finale);
    await setBalance(winningPlayer, "102");
    await finale("restart");
    const restarted = await status();
    assert.equal(restarted.finale.stage, "intro");
    assert.equal(restarted.finale.chipReward, null);
    assertPointChanges(original, restarted);
    const [originalRosterMember] = await fixtureQuery("SELECT tokens::TEXT AS tokens FROM players WHERE id = $1", [originalContributor.id]);
    assert.equal(units(originalRosterMember.tokens), 1000000n);
    assert.equal(balance(restarted, late), 1000000n);
    assert.ok(restarted.players.every((player) => units(player.tokens) === 1000000n));
  });

  await t.test("Starsza otwarta stawka i historyczna wypłata pozostają zapisane", async () => {
    await setSegment("pojedynki");
    await move("pojedynki", "start");
    const configure = () => move("pojedynki", "configure", { teamAId: "royal", teamBId: "ruby" });
    const bettor = roster.emerald[4];
    const bet = () => move("pojedynki", "bet", { targetTeamId: "royal" }, 200, bettor.cookie);

    await configure();
    const before = await status(bettor.cookie);
    const oldEventId = before.pojedynki.currentDuel.id;
    await bet();
    await move("pojedynki", "start-duel");
    // Seed the previous version's settlement: 4 chips returned and 2 paid by the losing team.
    await fixtureQuery(`
      WITH old_duel AS (
        UPDATE pojedynki_duels SET stage = 'result', winner_team_id = 'royal', settled_at = NOW(), ended_at = NOW()
        WHERE id = $1 RETURNING id
      ), old_bet AS (
        UPDATE pojedynki_bets SET result = 'won', payout = 6, settled_at = NOW()
        WHERE duel_id = $1 AND bettor_id = $2 RETURNING bettor_id
      ), old_stage AS (
        UPDATE game_state SET pojedynki_stage = 'result' WHERE id = 1
      )
      UPDATE players SET tokens = tokens + CASE WHEN id = $2 THEN 6 ELSE -0.4 END
      WHERE id = $2 OR (active AND team_id = 'ruby')
    `, [oldEventId, bettor.id]);
    const historical = await status(bettor.cookie);
    assert.equal(total(historical), total(before));
    assert.equal(balance(historical, bettor) - balance(before, bettor), 20000n);
    assert.equal(units(historical.pojedynki.currentDuel.viewerBetPayout), 60000n);
    await move("pojedynki", "finish", { eventId: oldEventId, winnerTeamId: "royal" }, 409);
    assert.deepEqual((await status(bettor.cookie)).players, historical.players);

    await move("pojedynki", "next");
    await configure();
    const { id: eventId } = (await status()).pojedynki.currentDuel;
    await fixtureQuery("UPDATE pojedynki_duels SET bet_stake = 2 WHERE id = $1", [eventId]);
    assert.equal(units((await status()).pojedynki.currentDuel.betStake), 20000n);
    await bet();
    const open = await status(bettor.cookie);
    assert.equal(balance(historical, bettor) - balance(open, bettor), 20000n);
    await move("pojedynki", "start-duel");
    await move("pojedynki", "finish", { eventId, winnerTeamId: "royal" });
    const settled = await status(bettor.cookie);
    assert.equal(total(settled), total(historical));
    assert.equal(balance(settled, bettor) - balance(historical, bettor), 20000n);
    assert.equal(units(settled.pojedynki.currentDuel.viewerBetPayout), 40000n);
    assert.deepEqual(settled.pojedynki.duels[0], historical.pojedynki.duels[0]);
  });

  await t.test("Zakłady za 10 i 4 żetony rozliczają własne stawki w tej samej rundzie", async () => {
    await move("pojedynki", "next");
    await move("pojedynki", "configure", { teamAId: "royal", teamBId: "ruby" });
    const before = await status();
    const { id: eventId, betStake } = before.pojedynki.currentDuel;
    assert.equal(units(betStake), 40000n);
    const correct = roster.onyx[1], incorrect = roster.onyx[2], standard = roster.onyx[3];
    assert.equal(balance(before, correct), 1000000n);
    assert.equal(balance(before, incorrect), 1000000n);
    // Exercise a recorded 10-chip stake without changing the game's configured stakes.
    await fixtureQuery(`
      WITH held AS (
        UPDATE players SET tokens = tokens - 10 WHERE id IN ($2, $3) RETURNING id
      )
      INSERT INTO pojedynki_bets (duel_id, bettor_id, target_team_id, stake)
      SELECT $1, id, CASE WHEN id = $2 THEN 'royal' ELSE 'ruby' END, 10 FROM held
    `, [eventId, correct.id, incorrect.id]);
    await move("pojedynki", "bet", { targetTeamId: "royal" }, 200, standard.cookie);
    const reserved = await status();
    assert.equal(balance(reserved, correct), 900000n);
    assert.equal(balance(reserved, incorrect), 900000n);
    assert.equal(total(reserved) + 240000n, total(before));
    await move("pojedynki", "start-duel");
    const finish = { eventId, winnerTeamId: "royal" };
    await move("pojedynki", "finish", finish);
    await move("pojedynki", "finish", finish, 409);
    const after = await status(correct.cookie);
    assert.equal(balance(after, correct), 1100000n);
    assert.equal(balance(after, incorrect), 900000n);
    assert.equal(balance(after, standard) - balance(before, standard), 40000n);
    assert.equal(units(after.pojedynki.currentDuel.viewerBetPayout), 200000n);
    for (const member of roster.ruby) assert.equal(balance(before, member) - balance(after, member), 28000n);
    for (const [index, member] of roster.royal.entries()) {
      assert.equal(balance(after, member) - balance(before, member), index < 4 ? 16667n : 16666n);
    }
    assert.equal(total(after), total(before));
  });

  await t.test("Starszy finał wznawia grę od pytania 5 lub zachowuje zakończony wynik", async () => {
    await setSegment("finale");
    const original = await status();
    const ranking = original.finale.ranking;
    const winner = ranking[0].teamId;
    const oldSummary = {
      stage: "summary", ranking, finalists: ranking.slice(0, 2), questionIndex: 3, overallWinner: winner,
      rounds: Array.from({ length: 4 }, () => ({ estimate: 10, direction: "more", winner, points: 0 })),
    };
    const seed = (state) => fixtureQuery("UPDATE game_state SET finale_state = $1::JSONB, finale_revision = gen_random_uuid()", [JSON.stringify(state)]);
    await seed(oldSummary);
    const resumed = await status();
    assert.equal(resumed.finale.stage, "question");
    assert.equal(resumed.finale.question.number, 5);
    assert.deepEqual(resumed.finale.winners, [winner, winner, winner, winner, null, null]);
    await command("finale", "finale", "complete", {}, { expected: 409 });
    await command("finale", "finale", "estimate", { value: "60" });
    assert.equal((await status()).finale.question.estimate, 60);
    await seed({ ...oldSummary, stage: "completed", finalRanking: ranking });
    const archived = await status();
    assert.equal(archived.finale.questionCount, 4);
    assert.equal(archived.finale.overallWinner, winner);
    assert.equal(archived.finale.chipReward, null);
    await command("finale", "finale", "complete", {}, { expected: 409 });
    assert.deepEqual((await status()).players, original.players);
  });
  await post("/api/auth/logout", observer);
  await request("/api/game/state", { cookie: observer, status: 401 });
});
