"use strict";

/* JAN-MITRA 2.0 - Frontend Application */

const API = "/api";

let currentUser = null;
let applications = [];
let users = [];

const $ = (id) => document.getElementById(id);

const loginForm = $("loginForm");
const dashboard = $("dashboard");
const message = $("message");
const panel = $("panel");
const welcome = $("welcome");
const sessionText = $("session");
const logoutButton = $("logout");

async function api(url, options = {}) {
  const response = await fetch(API + url, {
    credentials: "include",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || data.message || "Request failed.");
  }

  return data;
}

function showMessage(text, type = "info") {
  if (!message) return;

  message.textContent = text;
  message.className = "message " + type;
  message.hidden = false;
}

function clearMessage() {
  if (message) {
    message.textContent = "";
    message.hidden = true;
  }
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function formatDate(value) {
  if (!value) return "Not available";

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleString();
}

function statusLabel(status) {
  return String(status || "SUBMITTED")
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statusClass(status) {
  const value = String(status || "").toLowerCase();

  if (value.includes("reject")) return "rejected";
  if (value.includes("approved") || value.includes("selected")) return "approved";
  if (value.includes("pending") || value.includes("review")) return "pending";

  return "submitted";
}

function showLogin() {
  if (loginForm) loginForm.hidden = false;
  if (dashboard) dashboard.hidden = true;

  if (welcome) welcome.textContent = "";
  if (sessionText) sessionText.textContent = "";

  if (panel) panel.innerHTML = "";

  currentUser = null;
}

function showDashboard() {
  if (loginForm) loginForm.hidden = true;
  if (dashboard) dashboard.hidden = false;

  if (welcome) {
    welcome.textContent =
      "Welcome, " + (currentUser.displayName || currentUser.email);
  }

  if (sessionText) {
    sessionText.textContent = "Role: " + currentUser.role;
  }

  renderDashboard();
}

function card(title, content) {
  return `
    <section class="card">
      <h3>${escapeHTML(title)}</h3>
      ${content}
    </section>
  `;
}

function renderDashboard() {
  if (!panel || !currentUser) return;

  if (currentUser.role === "ADMIN") {
    renderAdmin();
  } else if (currentUser.role === "OFFICER") {
    renderOfficer();
  } else {
    renderCandidate();
  }
}

async function refreshApplications() {
  const data = await api("/applications");

  applications = Array.isArray(data)
    ? data
    : (data.applications || []);
}

function applicationCard(application, actions = "") {
  const officerDecision = application.officer_decision;
  const adminApproval = application.admin_approval;

  const showAppointment =
    adminApproval === "APPROVED" && application.centre_name;

  return `
    <article class="application-card card">
      <h3>${escapeHTML(application.full_name)}</h3>

      <p><strong>Application ID:</strong>
        ${escapeHTML(application.candidate_code)}</p>

      <p><strong>Type:</strong>
        ${escapeHTML(application.application_type)}</p>

      <p><strong>Email:</strong>
        ${escapeHTML(application.email)}</p>

      <p><strong>Submitted:</strong>
        ${escapeHTML(formatDate(application.submitted_at))}</p>

      <p><strong>Current status:</strong>
        <span class="status-badge ${statusClass(application.status)}">
          ${escapeHTML(statusLabel(application.status))}
        </span>
      </p>

      <p><strong>Officer decision:</strong>
        ${escapeHTML(statusLabel(officerDecision || "Not submitted"))}
      </p>

      <p><strong>Admin approval:</strong>
        ${escapeHTML(statusLabel(adminApproval || "Not submitted"))}
      </p>

      ${showAppointment
        ? `<p><strong>Test centre:</strong>
             ${escapeHTML(application.centre_name)},
             ${escapeHTML(application.centre_address)}</p>
           <p><strong>Appointment:</strong>
             ${escapeHTML(formatDate(application.appointment_at))}</p>`
        : ""}

      ${application.officer_reason
        ? `<p><strong>Officer remarks:</strong> ${escapeHTML(application.officer_reason)}</p>`
        : ""}

      ${application.admin_reason
        ? `<p><strong>Admin remarks:</strong> ${escapeHTML(application.admin_reason)}</p>`
        : ""}

      ${actions}
    </article>
  `;
}

/* CANDIDATE DASHBOARD */

function renderCandidate() {
  const myApplications = applications.filter(
    app => Number(app.candidate_id) === Number(currentUser.id)
  );

  panel.innerHTML = `
    <h2>Candidate Dashboard</h2>

    ${card("Driving Services", `
      <form id="applicationForm">
        <label>Full Name</label>
        <input name="fullName" required>

        <label>Mobile Number (masked)</label>
        <input name="mobileMasked" placeholder="XXXXXX1234">

        <label>Email</label>
        <input name="email" type="email" required
          value="${escapeHTML(currentUser.email)}">

        <label>Address</label>
        <textarea name="address"></textarea>

        <label>Application Type</label>
        <select name="applicationType" id="applicationType" required>
          <option value="LEARNER">Learner Licence</option>
          <option value="PERMANENT">Permanent Licence</option>
        </select>

        <label>Vehicle Class</label>
        <input name="vehicleClass" placeholder="Example: MCWG">

        <div id="learnerReferenceField" hidden>
          <label>Learner Licence Reference</label>
          <input name="learnerLicenceRef">
        </div>

        <label>Additional Remarks</label>
        <textarea name="remarks"></textarea>

        <button type="submit">Submit Application</button>
      </form>
    `)}

    <h2>My Applications</h2>

    ${myApplications.length
      ? myApplications.map(app => applicationCard(app)).join("")
      : "<p>No applications submitted yet.</p>"}
  `;

  const form = $("applicationForm");
  const type = $("applicationType");
  const referenceField = $("learnerReferenceField");

  type.addEventListener("change", () => {
    referenceField.hidden = type.value !== "PERMANENT";
  });

  form.addEventListener("submit", submitApplication);
}

async function submitApplication(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());

  try {
    await api("/applications", {
      method: "POST",
      body: JSON.stringify(values)
    });

    showMessage("Application submitted successfully.", "success");

    await refreshApplications();
    renderCandidate();
  } catch (error) {
    showMessage(error.message, "error");
  }
}

/* OFFICER DASHBOARD */

function renderOfficer() {
  // Officers only see applications that still need their recommendation.
  const pending = applications.filter(
    app => app.admin_approval === "NOT_SUBMITTED" ||
      app.admin_approval === "REJECTED"
  );

  panel.innerHTML = `
    <h2>Officer Dashboard</h2>

    <p>Review applications and submit recommendations.
       Final approval is reserved for Admin.</p>

    ${pending.length
      ? pending.map(app => `
        ${applicationCard(app, `
          <form class="officerForm" data-id="${app.id}">
            <label>Officer Recommendation</label>

            <select name="decision" required>
              <option value="">Select decision</option>
              <option value="UNDER_REVIEW">Under Review</option>
              <option value="SELECTED_FOR_TEST">Select for Test</option>
              <option value="REJECTED">Recommend Rejection</option>
            </select>

            <label>Remarks / Reason</label>
            <textarea name="reason"></textarea>

            <div class="testDetails" hidden>
              <label>Test Centre Name</label>
              <input name="centreName">

              <label>Test Centre Address</label>
              <input name="centreAddress">

              <label>Appointment Date and Time</label>
              <input name="appointmentAt" type="datetime-local">
            </div>

            <button type="submit">Submit Recommendation</button>
          </form>
        `)}
      `).join("")
      : "<p>No applications awaiting review.</p>"}
  `;

  document.querySelectorAll(".officerForm").forEach(form => {
    const decision = form.elements.decision;
    const details = form.querySelector(".testDetails");

    decision.addEventListener("change", () => {
      details.hidden = decision.value !== "SELECTED_FOR_TEST";
    });

    form.addEventListener("submit", submitOfficerDecision);
  });
}

async function submitOfficerDecision(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const id = form.dataset.id;
  const values = Object.fromEntries(new FormData(form).entries());

  if (values.decision === "SELECTED_FOR_TEST" &&
      (!values.centreName || !values.centreAddress || !values.appointmentAt)) {
    showMessage("Enter all test centre and appointment details.", "error");
    return;
  }

  if (values.decision === "REJECTED" && !values.reason.trim()) {
    showMessage("Enter a reason for rejection.", "error");
    return;
  }

  try {
    await api(`/applications/${id}/officer-decision`, {
      method: "PATCH",
      body: JSON.stringify(values)
    });

    showMessage("Recommendation sent to Admin for approval.", "success");

    await refreshApplications();
    renderOfficer();
  } catch (error) {
    showMessage(error.message, "error");
  }
}

/* ADMIN DASHBOARD */

function renderAdmin() {
  panel.innerHTML = `
    <h2>Admin Dashboard</h2>

    <p>Review Officer recommendations and approve or reject them.</p>

    <div id="adminApplications"></div>

    <hr>

    <h2>Registered Accounts</h2>
    <div id="adminUsers"></div>

    <hr>

    <h2>Create Privileged Account</h2>

    <form id="createUserForm">
      <label>Name</label>
      <input name="displayName" required>

      <label>Email</label>
      <input name="email" type="email" required>

      <label>Password (10–72 characters)</label>
      <input name="password" type="password"
        minlength="10" maxlength="72" required>

      <label>Role</label>
      <select name="role" required>
        <option value="ADMIN">Admin</option>
        <option value="OFFICER">Officer</option>
      </select>

      <button type="submit">Create Account</button>
    </form>
  `;

  const decisions = applications.filter(
    app => app.admin_approval === "PENDING"
  );

  $("adminApplications").innerHTML = decisions.length
    ? decisions.map(app => applicationCard(app, `
      ${app.officer_decision === "UNDER_REVIEW"
        ? `<p class="message">The Officer marked this as Under Review.
             Approving it will show "Under Review" as the final status
             to the candidate.</p>`
        : ""}

      <form class="adminForm" data-id="${app.id}">
        <label>Admin Decision</label>

        <select name="decision" required>
          <option value="">Select decision</option>
          <option value="APPROVED">Approve Officer Recommendation</option>
          <option value="REJECTED">Reject / Return for Review</option>
        </select>

        <label>Admin Remarks</label>
        <textarea name="reason"></textarea>

        <button type="submit">Confirm Final Decision</button>
      </form>
    `)).join("")
    : "<p>No recommendations waiting for Admin approval.</p>";

  document.querySelectorAll(".adminForm").forEach(form => {
    form.addEventListener("submit", submitAdminDecision);
  });

  $("createUserForm").addEventListener("submit", createPrivilegedAccount);

  loadUsers();
}

async function submitAdminDecision(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());

  if (values.decision === "REJECTED" && !values.reason.trim()) {
    showMessage("Enter a reason for returning the recommendation.", "error");
    return;
  }

  try {
    await api(`/applications/${form.dataset.id}/admin-approval`, {
      method: "PATCH",
      body: JSON.stringify(values)
    });

    showMessage("Final Admin decision saved.", "success");

    await refreshApplications();
    renderAdmin();
  } catch (error) {
    showMessage(error.message, "error");
  }
}

async function loadUsers() {
  try {
    const data = await api("/admin/users");

    users = Array.isArray(data) ? data : (data.users || []);

    const container = $("adminUsers");
    if (!container) return;

    container.innerHTML = users.map(user => `
      <article class="card">
        <p><strong>Name:</strong> ${escapeHTML(user.display_name)}</p>
        <p><strong>Email:</strong> ${escapeHTML(user.email)}</p>
        <p><strong>Role:</strong> ${escapeHTML(user.role)}</p>
        <p><strong>Account:</strong> ${user.active ? "Active" : "Inactive"}</p>
      </article>
    `).join("");
  } catch (error) {
    showMessage(error.message, "error");
  }
}

async function createPrivilegedAccount(event) {
  event.preventDefault();

  const values = Object.fromEntries(
    new FormData(event.currentTarget).entries()
  );

  try {
    await api("/admin/users", {
      method: "POST",
      body: JSON.stringify(values)
    });

    showMessage("Privileged account created.", "success");

    event.currentTarget.reset();
    await loadUsers();
  } catch (error) {
    showMessage(error.message, "error");
  }
}

/* LOGIN AND LOGOUT */

if (loginForm) {
  loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    clearMessage();

    const email = $("email").value.trim();
    const password = $("password").value;

    try {
      const data = await api("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password })
      });

      currentUser = data.user;

      await refreshApplications();

      showDashboard();
      showMessage("Login successful.", "success");
    } catch (error) {
      showMessage(error.message, "error");
    }
  });
}

if (logoutButton) {
  logoutButton.addEventListener("click", async () => {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch (error) {
      console.warn(error.message);
    }

    showLogin();
    showMessage("You have logged out.", "success");
  });
}

/* RESTORE EXISTING SESSION */

async function startApp() {
  try {
    const data = await api("/auth/me");

    currentUser = data.user;

    await refreshApplications();

    showDashboard();
  } catch {
    showLogin();
  }
}

startApp();
