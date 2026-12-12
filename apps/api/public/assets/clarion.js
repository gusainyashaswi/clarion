(() => {
  const status = document.querySelector("#page-status");
  const fallback = "Something went wrong. Try again.";
  const errors = new Map([
    ["EMAIL_TAKEN", "That email is already registered."],
    ["INVALID_CREDENTIALS", "The email or password is incorrect."],
    ["VALIDATION_ERROR", "Check your email and password and try again."],
  ]);
  const recordErrors = new Map([
    ["RECORD_NOT_FOUND", "This item is no longer available."],
    ["VALIDATION_ERROR", "The request was invalid. Try again."],
    ["UNAUTHENTICATED", "Your session has expired. Sign in again."],
  ]);

  async function authRequest(path, { method = "GET", fields, signal } = {}) {
    return fetch(path, {
      method,
      credentials: "same-origin",
      signal,
      ...(fields ? {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      } : {}),
    });
  }

  async function showError(response, messages = errors) {
    const body = await response.json().catch(() => null);
    status.textContent = messages.get(body?.error?.code) ?? fallback;
  }

  const tabs = [...document.querySelectorAll('[role="tab"]')];
  if (tabs.length) {
    function selectTab(tab) {
      for (const item of tabs) {
        const selected = item === tab;
        item.setAttribute("aria-selected", String(selected));
        item.tabIndex = selected ? 0 : -1;
        document.getElementById(item.getAttribute("aria-controls")).hidden = !selected;
      }
      status.textContent = "";
    }

    for (const [index, tab] of tabs.entries()) {
      tab.addEventListener("click", () => selectTab(tab));
      tab.addEventListener("keydown", (event) => {
        const destination = {
          ArrowLeft: (index + tabs.length - 1) % tabs.length,
          ArrowRight: (index + 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1,
        };
        if (!Object.hasOwn(destination, event.key)) return;
        event.preventDefault();
        const next = tabs[destination[event.key]];
        selectTab(next);
        next.focus();
      });
    }

    let submitting = false;
    for (const form of document.querySelectorAll("form")) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (submitting) return;
        submitting = true;
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        status.textContent = "";
        try {
          const fields = Object.fromEntries(new FormData(form));
          const action = form.getAttribute("action");
          const result = await authRequest(action, { method: "POST", fields });
          if (!result.ok) {
            await showError(result);
            return;
          }
          if (action === "/api/v1/auth/register") {
            const login = await authRequest("/api/v1/auth/login", { method: "POST", fields });
            if (!login.ok) {
              await showError(login);
              return;
            }
          }
          window.location.assign("/dashboard");
        } catch {
          status.textContent = fallback;
        } finally {
          submitting = false;
          button.disabled = false;
        }
      });
    }
  }

  const session = document.querySelector("#dashboard-session");
  if (session) {
    const signOut = document.querySelector("#sign-out");
    const email = document.querySelector("#session-email");
    const panels = document.querySelector("#dashboard-panels");
    const showHidden = document.querySelector("#show-hidden");
    const upcoming = document.querySelector("#upcoming-items");
    const upcomingEmpty = document.querySelector("#upcoming-empty");
    const calendarMonth = document.querySelector("#calendar-month");
    const calendarDays = document.querySelector("#calendar-days");
    const calendarEvents = document.querySelector("#calendar-events");
    const calendarEmpty = document.querySelector("#calendar-empty");
    const previous = document.querySelector("#calendar-previous");
    const next = document.querySelector("#calendar-next");
    const dashboardTools = document.querySelector("#dashboard-tools");
    const askForm = document.querySelector("#ask-form");
    const answerArea = document.querySelector("#ask-answer");
    const searchForm = document.querySelector("#search-form");
    const searchArea = document.querySelector("#search-results");
    const pipelineSummary = document.querySelector("#pipeline-summary");
    const tokenSummary = document.querySelector("#token-summary");
    const tokenWarning = document.querySelector("#token-warning");
    const runButton = document.querySelector("#run-now");
    const runStatus = document.querySelector("#run-status");
    const pollIntervalMs = 5_000;
    const pollLimitMs = 5 * 60_000;
    const noAnswerReasons = new Map([
      ["NO_ROUTE", "Try asking about a specific message, event, or opportunity."],
      ["NO_RESULTS", "No matching messages or records were found."],
      ["MODEL_DECLINED", "The available sources did not support an answer."],
      ["CITATION_REJECTED", "The answer could not be verified against its sources."],
      ["NO_MEMORY", "Ask a new question before following up."],
      ["MEMORY_EXHAUSTED", "Start a new question to continue."],
    ]);
    const timeZone = "Asia/Kolkata";
    const localMonth = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit",
    });
    const monthLabel = new Intl.DateTimeFormat("en-IN", {
      timeZone: "UTC", year: "numeric", month: "long",
    });
    const dateLabel = new Intl.DateTimeFormat("en-IN", {
      timeZone, day: "numeric", month: "short", year: "numeric",
    });
    const timeLabel = new Intl.DateTimeFormat("en-IN", {
      timeZone, hour: "numeric", minute: "2-digit", hour12: true,
    });
    let month;
    let upcomingRequest;
    let calendarRequest;
    let statusPage;

    function element(tag, value, className) {
      const node = document.createElement(tag);
      if (value !== undefined) node.textContent = value;
      if (className) node.className = className;
      return node;
    }

    function formatDate(value, dateOnly = false) {
      const date = new Date(value);
      return dateOnly ? dateLabel.format(date) : `${dateLabel.format(date)}, ${timeLabel.format(date)} IST`;
    }

    async function reportCode(response, target, body) {
      const errorBody = body ?? await response.json().catch(() => null);
      target.textContent = errorBody?.error?.code ?? fallback;
    }

    function renderAnswer(result) {
      const answered = result.outcome === "answered";
      answerArea.replaceChildren(element("p", answered ? "Answered" : "No answer", `badge ${answered ? "ok" : "neutral"}`));
      if (!answered) {
        const reason = noAnswerReasons.get(result.reason);
        if (reason) answerArea.append(element("p", reason));
        return;
      }
      for (const { text, citations } of result.sentences) {
        const sentence = element("p", text);
        for (const id of citations) sentence.append(element("small", id));
        answerArea.append(sentence);
      }
      const sources = element("ul", undefined, "tool-results");
      for (const source of result.sources) {
        const item = element("li");
        const kind = { message: "Message", event: "Event", opportunity: "Opportunity" }[source.kind];
        item.append(element("span", kind, "badge neutral"), element("small", source.id));
        item.append(element("p", source.kind === "message" ? source.subject || "No subject" : source.name));
        if (source.sentAt) item.append(element("p", formatDate(source.sentAt)));
        if (source.excerpt) item.append(element("p", source.excerpt));
        if (source.startsAt) item.append(element("p", formatDate(source.startsAt)));
        if (source.location) item.append(element("p", source.location));
        if (source.deadline) item.append(element("p", formatDate(source.deadline, source.deadlineKind === "date")));
        sources.append(item);
      }
      answerArea.append(element("h3", "Sources"), sources);
    }

    function renderSearch({ results }) {
      if (!results.length) {
        searchArea.replaceChildren(element("p", "0 results"), element("p", "No messages match that search."));
        return;
      }
      const list = element("ul", undefined, "tool-results");
      for (const result of results) {
        const item = element("li");
        const chat = result.source.kind === "chat";
        item.append(element("h3", result.subject || "No subject"), element("span", chat ? "Chat" : "Gmail", "badge neutral"));
        if (chat && result.source.spaceName) item.append(element("small", result.source.spaceName));
        item.append(element("p", formatDate(result.sentAt)));
        if (result.sender) item.append(element("p", result.sender));
        item.append(element("p", result.excerpt));
        list.append(item);
      }
      searchArea.replaceChildren(element("p", `${results.length} ${results.length === 1 ? "result" : "results"}`), list);
    }

    function bindPanelForm(form, makeRequest, render) {
      const button = form.querySelector('button[type="submit"]');
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        status.textContent = "";
        try {
          const response = await makeRequest(new FormData(form));
          if (response.ok) render(await response.json());
          else await reportCode(response, status);
        } catch {
          status.textContent = fallback;
        } finally {
          button.disabled = false;
        }
      });
    }

    bindPanelForm(askForm, (fields) => authRequest("/api/v1/assistant/answer", {
      method: "POST", fields: { question: fields.get("question").trim(), followUp: fields.has("followUp") },
    }), renderAnswer);
    bindPanelForm(searchForm, (fields) => {
      const query = new URLSearchParams({
        q: fields.get("q").trim(), source: fields.get("source"), includeDuplicates: String(fields.has("includeDuplicates")),
      });
      return authRequest(`/api/v1/search?${query}`);
    }, renderSearch);

    async function refreshTokenStatus(signal) {
      try {
        const response = await authRequest("/api/v1/accounts/token-status", { signal });
        if (!response.ok) {
          await reportCode(response, status);
          tokenSummary.replaceChildren(element("p", "Google token status is unavailable."));
          return;
        }
        const { accounts } = await response.json();
        if (signal.aborted) return;
        tokenSummary.replaceChildren(...accounts.map(({ provider, state, daysRemaining }) => {
          const line = element("p", provider === "gmail" ? "Gmail " : "Google Chat ");
          line.append(element("span", state, `badge ${["ok", "soon", "expired"].includes(state) ? state : "neutral"}`));
          line.append(element("span", daysRemaining === null ? " · Days remaining unknown" : ` · ${daysRemaining} ${daysRemaining === 1 ? "day" : "days"} remaining`));
          return line;
        }));
        if (!accounts.length) tokenSummary.append(element("p", "No Google accounts connected."));
        tokenWarning.hidden = !accounts.some(({ state }) => state === "soon" || state === "expired");
      } catch {
        if (signal.aborted) return;
        status.textContent = fallback;
        tokenSummary.replaceChildren(element("p", "Google token status is unavailable."));
      }
    }

    async function refreshLastRun(signal, errorTarget) {
      const response = await authRequest("/api/v1/pipeline/last-run", { signal });
      if (!response.ok) {
        if (!signal.aborted) await reportCode(response, errorTarget);
        return undefined;
      }
      const { run } = await response.json();
      if (signal.aborted) return undefined;
      if (!run) {
        pipelineSummary.replaceChildren(element("p", "No runs yet."));
        return null;
      }
      const state = { succeeded: "ok", partial: "soon", failed: "failed" }[run.status] ?? "neutral";
      const line = element("p", `${run.trigger} · `);
      line.append(element("span", run.status, `badge ${state}`));
      if (run.finishedAt) line.append(element("span", ` · Finished ${formatDate(run.finishedAt)}`));
      const steps = Object.entries(run.steps).map(([name, { status: stepStatus, counts }]) => {
        const label = name.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
        const values = Object.entries(counts).map(([count, value]) => `${count}: ${value}`).join(", ");
        return element("p", `${label} · ${stepStatus}${values ? ` · ${values}` : ""}`);
      });
      pipelineSummary.replaceChildren(line, ...steps);
      return run;
    }

    async function pollRun(pageSignal, runId, previousId) {
      const timeout = AbortSignal.timeout(pollLimitMs);
      const signal = AbortSignal.any([pageSignal, timeout]);
      try {
        while (!signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
          if (signal.aborted) break;
          const run = await refreshLastRun(signal, runStatus);
          if (run === undefined) return false;
          const observed = run && (runId ? run.id === runId : run.id !== previousId);
          if (observed && run.status !== "running") {
            runStatus.textContent = `Run finished: ${run.status}.`;
            return true;
          }
        }
      } catch {
        if (!signal.aborted) runStatus.textContent = fallback;
      }
      if (timeout.aborted && !pageSignal.aborted) {
        runStatus.textContent = "Stopped checking after five minutes. Reload to see the latest run.";
      }
      return false;
    }

    async function loadStatus(signal) {
      runStatus.textContent = "";
      runButton.disabled = true;
      let canStart = true;
      try {
        const run = await refreshLastRun(signal, runStatus);
        if (run?.status === "running") {
          runStatus.textContent = "A run is already in progress.";
          canStart = await pollRun(signal, run.id);
        } else if (run === undefined && !signal.aborted) {
          pipelineSummary.replaceChildren(element("p", "The last run is unavailable."));
        }
      } catch {
        if (!signal.aborted) {
          runStatus.textContent = fallback;
          pipelineSummary.replaceChildren(element("p", "The last run is unavailable."));
        }
      } finally {
        if (!signal.aborted) runButton.disabled = !canStart;
      }
    }

    runButton.addEventListener("click", async () => {
      if (runButton.disabled) return;
      const { signal } = statusPage;
      runButton.disabled = true;
      runStatus.textContent = "";
      let canStart = true;
      try {
        const response = await authRequest("/api/v1/pipeline/run", { method: "POST", signal });
        const body = await response.json().catch(() => null);
        if (signal.aborted) return;
        if (response.status === 202 && body?.run?.id) {
          runStatus.textContent = "Run started";
          canStart = await pollRun(signal, body.run.id);
        } else if (response.status === 409 && body?.error?.code === "PIPELINE_BUSY") {
          runStatus.textContent = "A run is already in progress.";
          const run = await refreshLastRun(signal, runStatus);
          canStart = run !== undefined && await pollRun(signal, run?.status === "running" ? run.id : null, run?.id);
        } else {
          runStatus.textContent = body?.error?.code ?? fallback;
        }
      } catch {
        if (!signal.aborted) runStatus.textContent = fallback;
      } finally {
        if (!signal.aborted) runButton.disabled = !canStart;
      }
    });

    window.addEventListener("pagehide", () => statusPage?.abort());

    async function loadRecords(path, signal) {
      try {
        const response = await authRequest(path, { signal });
        if (!response.ok) {
          if (!signal.aborted) await showError(response, recordErrors);
          return null;
        }
        return await response.json();
      } catch {
        if (!signal.aborted) status.textContent = fallback;
        return null;
      }
    }

    function upcomingCard(item) {
      const hidden = item.interest === "not_interested";
      const following = item.interest === "following";
      const card = element("li", undefined, "card upcoming-item");
      const meta = element("div", undefined, "upcoming-meta");
      const date = new Date(item.time);
      const dateTime = item.deadlineKind === "date"
        ? dateLabel.format(date)
        : `${dateLabel.format(date)}, ${timeLabel.format(date)} IST`;
      const time = element("time", dateTime);
      time.dateTime = item.time;
      meta.append(element("span", item.kind === "event" ? "Event" : "Deadline", "badge neutral"), time);
      if (following) meta.append(element("span", "Following", "badge ok"));
      if (hidden) meta.append(element("span", "Hidden", "badge neutral"));

      const actions = element("div", undefined, "upcoming-actions");
      const follow = element("button", hidden ? "Follow again" : "Follow", "secondary");
      follow.type = "button";
      if (!hidden) follow.setAttribute("aria-pressed", String(following));
      follow.addEventListener("click", () => updateInterest(item, "following", actions));
      actions.append(follow);
      if (!hidden) {
        const dismiss = element("button", "Not interested", "secondary");
        dismiss.type = "button";
        dismiss.addEventListener("click", () => updateInterest(item, "not_interested", actions));
        actions.append(dismiss);
      }
      card.append(element("h3", item.name), meta, actions);
      return card;
    }

    async function refreshUpcoming() {
      upcomingRequest?.abort();
      upcomingRequest = new AbortController();
      const { signal } = upcomingRequest;
      const query = showHidden.checked ? "?includeNotInterested=true" : "";
      const result = await loadRecords(`/api/v1/records/upcoming${query}`, signal);
      if (signal.aborted || !result) return;
      upcoming.replaceChildren(...result.items.map(upcomingCard));
      upcomingEmpty.hidden = result.items.length !== 0;
    }

    function renderCalendar(start, days) {
      const year = start.getUTCFullYear();
      const monthIndex = start.getUTCMonth();
      const offset = (start.getUTCDay() + 6) % 7;
      const length = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
      const datesWithEvents = new Set(days.map(({ date }) => Number(date.slice(-2))));
      const weeks = [];
      for (let position = 0; position < offset + length; position += 7) {
        const row = element("tr");
        for (let column = 0; column < 7; column++) {
          const day = position + column - offset + 1;
          const cell = element("td");
          if (day >= 1 && day <= length) {
            cell.textContent = String(day);
            if (datesWithEvents.has(day)) {
              const dot = element("span", undefined, "calendar-dot");
              dot.setAttribute("aria-hidden", "true");
              cell.append(dot);
            }
          }
          row.append(cell);
        }
        weeks.push(row);
      }
      calendarDays.replaceChildren(...weeks);
      calendarEvents.replaceChildren(...days.flatMap(({ date, events }) => events.map(({ name }) => {
        const entry = element("li");
        const label = element("time", dateLabel.format(new Date(date)));
        label.dateTime = date;
        entry.append(label, element("span", name));
        return entry;
      })));
    }

    async function refreshCalendar() {
      calendarRequest?.abort();
      calendarRequest = new AbortController();
      const { signal } = calendarRequest;
      const start = month;
      const key = start.toISOString().slice(0, 7);
      calendarMonth.textContent = monthLabel.format(start);
      previous.disabled = key === "2000-01";
      next.disabled = key === "2100-12";
      calendarEmpty.hidden = true;
      renderCalendar(start, []);
      const result = await loadRecords(`/api/v1/records/calendar?month=${key}`, signal);
      if (signal.aborted || !result) return;
      renderCalendar(start, result.days);
      calendarEmpty.hidden = result.days.length !== 0;
    }

    async function updateInterest(item, interest, actions) {
      const buttons = [...actions.querySelectorAll("button")];
      for (const button of buttons) button.disabled = true;
      status.textContent = "";
      try {
        const path = `/api/v1/records/${encodeURIComponent(item.kind)}/${encodeURIComponent(item.id)}/interest`;
        const response = await authRequest(path, { method: "POST", fields: { interest } });
        if (!response.ok) {
          await showError(response, recordErrors);
          return;
        }
        await Promise.all([refreshUpcoming(), refreshCalendar()]);
      } catch {
        status.textContent = fallback;
      } finally {
        for (const button of buttons) button.disabled = false;
      }
    }

    showHidden.addEventListener("change", () => {
      status.textContent = "";
      void refreshUpcoming();
    });
    function moveMonth(offset) {
      status.textContent = "";
      month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + offset, 1));
      void refreshCalendar();
    }
    previous.addEventListener("click", () => moveMonth(-1));
    next.addEventListener("click", () => moveMonth(1));

    window.addEventListener("pageshow", async () => {
      session.hidden = true;
      panels.hidden = true;
      dashboardTools.hidden = true;
      email.textContent = "";
      status.textContent = "";
      try {
        const response = await authRequest("/api/v1/auth/me");
        if (response.status === 401) {
          window.location.replace("/");
          return;
        }
        if (!response.ok) {
          await showError(response);
          return;
        }
        const { user } = await response.json();
        email.textContent = user.email;
        session.hidden = false;
        panels.hidden = false;
        dashboardTools.hidden = false;
        statusPage?.abort();
        statusPage = new AbortController();
        void loadStatus(statusPage.signal);
        void refreshTokenStatus(statusPage.signal);
        const parts = localMonth.formatToParts(new Date());
        const year = Number(parts.find(({ type }) => type === "year").value);
        const monthNumber = Number(parts.find(({ type }) => type === "month").value);
        month = new Date(Date.UTC(year, monthNumber - 1, 1));
        await Promise.all([refreshUpcoming(), refreshCalendar()]);
      } catch {
        status.textContent = fallback;
      }
    });

    signOut.addEventListener("click", async () => {
      signOut.disabled = true;
      status.textContent = "";
      try {
        const response = await authRequest("/api/v1/auth/logout", { method: "POST" });
        if (response.ok) {
          window.location.replace("/");
          return;
        }
        await showError(response);
      } catch {
        status.textContent = fallback;
      } finally {
        signOut.disabled = false;
      }
    });
  }
})();
