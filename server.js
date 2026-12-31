"use strict";

require("dotenv").config();

const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");
const PgSession = require("connect-pg-simple")(session);
const path = require("path");

const app = express();
app.set("trust proxy", 1);

const PORT = process.env.PORT || 3000;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing.");
}

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET must contain at least 32 characters.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production"
    ? { rejectUnauthorized: false }
    : false
});

const ROLES = ["ADMIN", "OFFICER", "CITIZEN"];
const TYPES = ["LEARNER", "PERMANENT"];

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(session({
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 30 * 60 * 1000
  }
}));

app.use(express.static(path.join(__dirname, "public")));

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('ADMIN','OFFICER','CITIZEN')),
      display_name TEXT NOT NULL,
      active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS applications (
      id SERIAL PRIMARY KEY,
      candidate_id INTEGER REFERENCES users(id),
      candidate_code TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      mobile_masked TEXT,
      email TEXT NOT NULL,
      address TEXT,
      application_type TEXT NOT NULL,
      vehicle_class TEXT,
      learner_licence_ref TEXT,
      remarks TEXT,
      status TEXT DEFAULT 'SUBMITTED',
      officer_decision TEXT,
      officer_reason TEXT,
      centre_name TEXT,
      centre_address TEXT,
      appointment_at TIMESTAMPTZ,
      admin_approval TEXT DEFAULT 'NOT_SUBMITTED',
      admin_reason TEXT,
      submitted_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER,
      action TEXT NOT NULL,
      details TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS applications_candidate_idx
      ON applications(candidate_id);

    CREATE INDEX IF NOT EXISTS applications_status_idx
      ON applications(status);
  `);

  await seedPrivilegedAccounts();
}

async function seedPrivilegedAccounts() {
  const accounts = [
    {
      email: process.env.ADMIN1_EMAIL,
      password: process.env.ADMIN1_PASSWORD,
      name: process.env.ADMIN1_NAME || "Admin 1",
      role: "ADMIN"
    },
    {
      email: process.env.ADMIN2_EMAIL,
      password: process.env.ADMIN2_PASSWORD,
      name: process.env.ADMIN2_NAME || "Admin 2",
      role: "ADMIN"
    },
    {
      email: process.env.OFFICER_EMAIL,
      password: process.env.OFFICER_PASSWORD,
      name: process.env.OFFICER_NAME || "Officer",
      role: "OFFICER"
    }
  ];

  for (const account of accounts) {
    if (!account.email || !account.password) {
      console.warn("Privileged account environment variables are incomplete.");
      continue;
    }

    const existing = await pool.query(
      "SELECT id FROM users WHERE email = $1",
      [account.email.toLowerCase()]
    );

    if (existing.rowCount) continue;

    const hash = await bcrypt.hash(account.password, 12);

    await pool.query(
      `INSERT INTO users (email,password_hash,role,display_name)
       VALUES ($1,$2,$3,$4)`,
      [
        account.email.toLowerCase(),
        hash,
        account.role,
        account.name
      ]
    );
  }
}

function safeUser(user) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    displayName: user.display_name,
    active: user.active
  };
}

async function auth(req, res, next) {
  try {
    if (!req.session.userId) {
      return res.status(401).json({ error: "Please sign in." });
    }

    const result = await pool.query(
      "SELECT * FROM users WHERE id=$1 AND active=TRUE",
      [req.session.userId]
    );

    if (!result.rowCount) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: "Account inactive or not found." });
    }

    req.user = result.rows[0];
    next();
  } catch (error) {
    next(error);
  }
}

function allow(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Access denied." });
    }
    next();
  };
}

async function audit(userId, action, details = "") {
  await pool.query(
    `INSERT INTO audit_logs (user_id,action,details)
     VALUES ($1,$2,$3)`,
    [userId, action, details]
  );
}

app.get("/api/health", (req, res) => {
  res.json({ status: "OK", service: "JAN-MITRA 2.0" });
});

app.post("/api/auth/register", async (req, res, next) => {
  try {
    const { displayName, fullName, email, mobileMasked, password } = req.body;

    const name = String(displayName || fullName || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();

    if (!name || !cleanEmail || !password) {
      return res.status(400).json({ error: "Name, email and password are required." });
    }

    if (password.length < 10 || password.length > 72) {
      return res.status(400).json({ error: "Password must be 10–72 characters." });
    }

    const hash = await bcrypt.hash(password, 12);

    const result = await pool.query(
      `INSERT INTO users (email,password_hash,role,display_name)
       VALUES ($1,$2,'CITIZEN',$3)
       RETURNING *`,
      [cleanEmail, hash, name]
    );

    await audit(result.rows[0].id, "REGISTER", "Citizen registered");

    res.status(201).json({
      message: "Registration successful. Please sign in.",
      user: safeUser(result.rows[0])
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Email already registered." });
    }
    next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    const result = await pool.query(
      "SELECT * FROM users WHERE email=$1 AND active=TRUE",
      [email]
    );

    if (!result.rowCount) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);

    if (!valid) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    req.session.regenerate((error) => {
      if (error) return next(error);

      req.session.userId = user.id;

      req.session.save(async (saveError) => {
        if (saveError) return next(saveError);

        try {
          await audit(user.id, "LOGIN");
          res.json({ user: safeUser(user) });
        } catch (auditError) {
          next(auditError);
        }
      });
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/auth/me", auth, (req, res) => {
  res.json({ user: safeUser(req.user) });
});

app.post("/api/auth/logout", auth, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ message: "Logged out." });
  });
});

app.get("/api/applications", auth, async (req, res, next) => {
  try {
    let result;

    if (req.user.role === "CITIZEN") {
      result = await pool.query(
        `SELECT * FROM applications
         WHERE candidate_id=$1
         ORDER BY submitted_at DESC`,
        [req.user.id]
      );
    } else {
      result = await pool.query(
        "SELECT * FROM applications ORDER BY submitted_at DESC"
      );
    }

    res.json({ applications: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/applications", auth, allow("CITIZEN"), async (req, res, next) => {
  try {
    const {
      fullName,
      mobileMasked,
      email,
      address,
      applicationType,
      vehicleClass,
      learnerLicenceRef,
      remarks
    } = req.body;

    if (!fullName || !email || !applicationType) {
      return res.status(400).json({ error: "Name, email and application type are required." });
    }

    if (!TYPES.includes(applicationType)) {
      return res.status(400).json({ error: "Invalid application type." });
    }

    if (applicationType === "PERMANENT" && !learnerLicenceRef) {
      return res.status(400).json({ error: "Learner licence reference is required." });
    }

    const code = "JM-" + Date.now().toString(36).toUpperCase();

    const result = await pool.query(
      `INSERT INTO applications
       (candidate_id,candidate_code,full_name,mobile_masked,email,address,
        application_type,vehicle_class,learner_licence_ref,remarks)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        req.user.id, code, fullName, mobileMasked || null,
        email, address || null, applicationType,
        vehicleClass || null, learnerLicenceRef || null,
        remarks || null
      ]
    );

    await audit(req.user.id, "APPLICATION_SUBMITTED", code);

    res.status(201).json({ application: result.rows[0] });
  } catch (error) {
    next(error);
  }
});

app.patch(
  "/api/applications/:id/officer-decision",
  auth,
  allow("OFFICER"),
  async (req, res, next) => {
    try {
      const {
        decision,
        reason,
        centreName,
        centreAddress,
        appointmentAt
      } = req.body;

      const allowed = ["UNDER_REVIEW", "SELECTED_FOR_TEST", "REJECTED"];

      if (!allowed.includes(decision)) {
        return res.status(400).json({ error: "Invalid officer decision." });
      }

      if (decision === "REJECTED" && !String(reason || "").trim()) {
        return res.status(400).json({ error: "A reason is required for rejection." });
      }

      if (decision === "SELECTED_FOR_TEST" &&
          (!centreName || !centreAddress || !appointmentAt)) {
        return res.status(400).json({
          error: "Test centre and appointment details are required."
        });
      }

      const result = await pool.query(
        `UPDATE applications SET
          officer_decision=$1,
          officer_reason=$2,
          centre_name=$3,
          centre_address=$4,
          appointment_at=$5,
          admin_approval='PENDING',
          status='AWAITING_ADMIN_APPROVAL',
          updated_at=NOW()
         WHERE id=$6
           AND admin_approval IN ('NOT_SUBMITTED','REJECTED')
         RETURNING *`,
        [
          decision, reason || null, centreName || null,
          centreAddress || null, appointmentAt || null,
          req.params.id
        ]
      );

      if (!result.rowCount) {
        return res.status(409).json({
          error: "This application is awaiting Admin approval or is already final."
        });
      }

      await audit(req.user.id, "OFFICER_RECOMMENDATION", String(req.params.id));

      res.json({ application: result.rows[0] });
    } catch (error) {
      next(error);
    }
  }
);

app.patch(
  "/api/applications/:id/admin-approval",
  auth,
  allow("ADMIN"),
  async (req, res, next) => {
    try {
      const { decision, reason } = req.body;

      if (!["APPROVED", "REJECTED"].includes(decision)) {
        return res.status(400).json({ error: "Invalid admin decision." });
      }

      if (decision === "REJECTED" && !String(reason || "").trim()) {
        return res.status(400).json({ error: "A reason is required." });
      }

      const result = await pool.query(
        `UPDATE applications SET
          admin_approval=$1,
          admin_reason=$2,
          status=CASE
            WHEN $1='APPROVED' THEN officer_decision
            ELSE 'RETURNED_FOR_REVIEW'
          END,
          updated_at=NOW()
         WHERE id=$3
           AND admin_approval='PENDING'
           AND officer_decision IS NOT NULL
         RETURNING *`,
        [decision, reason || null, req.params.id]
      );

      if (!result.rowCount) {
        return res.status(409).json({
          error: "No pending officer recommendation is available for approval."
        });
      }

      await audit(req.user.id, "ADMIN_FINAL_DECISION", String(req.params.id));

      res.json({ application: result.rows[0] });
    } catch (error) {
      next(error);
    }
  }
);

app.get("/api/admin/users", auth, allow("ADMIN"), async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id,email,role,display_name,active,created_at
       FROM users ORDER BY created_at DESC`
    );

    res.json({ users: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/users", auth, allow("ADMIN"), async (req, res, next) => {
  try {
    const { email, password, displayName, role } = req.body;

    if (!["ADMIN", "OFFICER"].includes(role)) {
      return res.status(400).json({ error: "Only Admin or Officer accounts can be created here." });
    }

    if (!email || !password || password.length < 10 || password.length > 72) {
      return res.status(400).json({ error: "Valid email and 10–72 character password are required." });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(9132026)");

      const count = await client.query(
        "SELECT COUNT(*)::int AS total FROM users WHERE role=$1",
        [role]
      );

      const maximum = role === "ADMIN" ? 2 : 1;

      if (count.rows[0].total >= maximum) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: `Maximum ${maximum} ${role} account(s) already exist.`
        });
      }

      const hash = await bcrypt.hash(password, 12);

      const created = await client.query(
        `INSERT INTO users (email,password_hash,role,display_name)
         VALUES ($1,$2,$3,$4)
         RETURNING id,email,role,display_name,active`,
        [email.toLowerCase(), hash, role, displayName || role]
      );

      await client.query("COMMIT");
      res.status(201).json({ user: created.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Email already exists." });
    }
    next(error);
  }
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({
    error: "Server error. Please try again later."
  });
});

initDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`JAN-MITRA 2.0 running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Database startup failed:", error);
    process.exit(1);
  });
