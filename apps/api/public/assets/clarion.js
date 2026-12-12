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

    function element(tag, value, className) {
      const node = document.createElement(tag);
      if (value !== undefined) node.textContent = value;
      if (className) node.className = className;
      return node;
    }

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
