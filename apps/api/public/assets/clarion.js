(() => {
  const status = document.querySelector("#page-status");
  const fallback = "Something went wrong. Try again.";
  const errors = new Map([
    ["EMAIL_TAKEN", "That email is already registered."],
    ["INVALID_CREDENTIALS", "The email or password is incorrect."],
    ["VALIDATION_ERROR", "Check your email and password and try again."],
  ]);

  async function authRequest(path, { method = "GET", fields } = {}) {
    return fetch(path, {
      method,
      credentials: "same-origin",
      ...(fields ? {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      } : {}),
    });
  }

  async function showError(response) {
    const body = await response.json().catch(() => null);
    status.textContent = errors.get(body?.error?.code) ?? fallback;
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

    window.addEventListener("pageshow", async () => {
      session.hidden = true;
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
