(function (){
  'use strict';

  /* Staff page for returns: staff sign in with the shared staff password (STAFF_PASSWORD), see the returns waiting
   * to arrive and mark them received. Calls to orders carry the internal token (INTERNAL_TOKEN), which orders
   * requires on those endpoints. With no STAFF_PASSWORD set, staff access is off (503).
   *
   *   GET  /staff/session              -> {enabled, staff}
   *   POST /staff/login   {password}   -> 200 {staff: true}, 401 wrong, 429 too many tries, 503 not set up
   *   POST /staff/logout               -> 200 {staff: false}
   *   GET  /staff/returns              -> returns waiting to arrive (oldest first)
   *   POST /staff/returns/:id/receive {damaged: [itemId]} -> the return as received
   *
   * Every POST must be JSON (415 otherwise): a cross-site form can't send JSON. */

  var express   = require("express")
    , request   = require("request")
    , crypto    = require("crypto")
    , endpoints = require("../endpoints")
    , helpers   = require("../../helpers")
    , app       = express()

  var RETURN_ID = /^[0-9a-f]{24}-R[0-9]{1,6}$/;
  var SOCK_ID = /^[A-Za-z0-9_-]{1,64}$/;
  var MAX_FAILURES = 5;
  var LOCKOUT_MS = 15 * 60 * 1000;
  var failures = {}; // client -> {count, first}

  function staffPassword() {
    return (process.env.STAFF_PASSWORD || "").trim();
  }

  function internalHeaders() {
    var token = (process.env.INTERNAL_TOKEN || "").trim();
    return token ? {"X-Internal-Token": token} : {};
  }

  /* Same time whatever is typed: both sides are hashed to the same length first. */
  function samePassword(given, expected) {
    var a = crypto.createHash("sha256").update(String(given)).digest();
    var b = crypto.createHash("sha256").update(String(expected)).digest();
    return crypto.timingSafeEqual(a, b);
  }

  function client(req) {
    return req.ip || (req.connection && req.connection.remoteAddress) || "unknown";
  }

  function lockedOut(key, now) {
    var entry = failures[key];
    if (!entry) {
      return false;
    }
    if (now - entry.first > LOCKOUT_MS) {
      delete failures[key];
      return false;
    }
    return entry.count >= MAX_FAILURES;
  }

  function recordFailure(key, now) {
    var entry = failures[key];
    if (!entry || now - entry.first > LOCKOUT_MS) {
      failures[key] = {count: 1, first: now};
    } else {
      entry.count++;
    }
  }

  function isStaff(req) {
    return !!(req.session && req.session.staff === true);
  }

  function requireStaff(req, res, next) {
    if (!staffPassword()) {
      return res.status(503).json({message: "Staff access is not set up."});
    }
    if (!isStaff(req)) {
      return res.status(401).json({message: "Please sign in as staff."});
    }
    next();
  }

  /* orders' own refusal, or the fallback for anything that looks like a framework error. */
  function staffMessage(result, fallback) {
    var message = result && typeof result.message === "string" ? result.message : "";
    if (!message || message.length > 300 || /works\.weave|Could not read|Exception|reference chain/.test(message)) {
      return fallback;
    }
    return message;
  }

  app.get("/staff/session", function (req, res) {
    res.status(200).json({enabled: !!staffPassword(), staff: !!staffPassword() && isStaff(req)});
  });

  app.post("/staff/login", function (req, res) {
    var expected = staffPassword();
    if (!expected) {
      return res.status(503).json({message: "Staff access is not set up."});
    }
    if (!req.is("application/json")) {
      return res.status(415).json({message: "Signing in needs a JSON request."});
    }
    var key = client(req);
    var now = Date.now();
    if (lockedOut(key, now)) {
      return res.status(429).json({message: "Too many wrong passwords. Please wait 15 minutes and try again."});
    }
    var given = req.body && typeof req.body.password === "string" ? req.body.password : "";
    if (!given || given.length > 200 || !samePassword(given, expected)) {
      recordFailure(key, now);
      return res.status(401).json({message: "Wrong staff password."});
    }
    delete failures[key];
    // A fresh session for staff, so a session id set before signing in can't be reused to act as staff.
    var signIn = function () {
      req.session.staff = true;
      res.status(200).json({staff: true});
    };
    if (typeof req.session.regenerate === "function") {
      req.session.regenerate(function (err) {
        if (err) {
          return res.status(500).json({message: "Could not sign in right now. Please try again."});
        }
        signIn();
      });
    } else {
      signIn();
    }
  });

  app.post("/staff/logout", function (req, res) {
    if (!req.is("application/json")) {
      return res.status(415).json({message: "Signing out needs a JSON request."});
    }
    if (req.session) {
      req.session.staff = false;
    }
    res.status(200).json({staff: false});
  });

  app.get("/staff/returns", requireStaff, function (req, res) {
    request.get({uri: endpoints.ordersUrl + "/returns?status=REQUESTED", headers: internalHeaders()},
      function (error, response, body) {
        if (error) {
          console.log("Staff returns lookup failed: " + error);
          return res.status(502).json({message: "Could not load the returns right now. Please try again."});
        }
        var returns = helpers.parseJson(body);
        if (response.statusCode === 401) {
          console.log("orders refused the internal token: is INTERNAL_TOKEN the same on front-end and orders?");
          return res.status(502).json({message: "Staff access is misconfigured (internal token). Please tell the admin."});
        }
        if (response.statusCode !== 200 || !Array.isArray(returns)) {
          console.log("Staff returns lookup failed with status " + response.statusCode);
          return res.status(502).json({message: "Could not load the returns right now. Please try again."});
        }
        res.status(200).json(returns);
      });
  });

  app.post("/staff/returns/:id/receive", requireStaff, function (req, res) {
    if (!req.is("application/json")) {
      return res.status(415).json({message: "Receiving a return needs a JSON request."});
    }
    if (!RETURN_ID.test(req.params.id)) {
      return res.status(404).json({message: "Return not found."});
    }
    var damaged = (req.body && req.body.damaged) || [];
    if (!Array.isArray(damaged) || damaged.length > 50 || damaged.some(function (id) {
      return typeof id !== "string" || !SOCK_ID.test(id);
    })) {
      return res.status(400).json({message: "Damaged socks must be a list of sock ids."});
    }
    var options = {
      uri: endpoints.ordersUrl + "/returns/" + req.params.id + "/receive",
      json: true,
      headers: internalHeaders(),
      body: {damaged: damaged}
    };
    request.post(options, function (error, response, result) {
      if (error) {
        console.log("Receiving return failed: " + error);
        return res.status(502).json({message: "Could not mark the return received right now. Please try again."});
      }
      if (response.statusCode === 200) {
        return res.status(200).json(result);
      }
      if (response.statusCode === 404) {
        return res.status(404).json({message: "Return not found."});
      }
      if (response.statusCode === 400 || response.statusCode === 409) {
        return res.status(response.statusCode).json({message: staffMessage(result, "This return can't be received.")});
      }
      if (response.statusCode === 401) {
        console.log("orders refused the internal token: is INTERNAL_TOKEN the same on front-end and orders?");
        return res.status(502).json({message: "Staff access is misconfigured (internal token). Please tell the admin."});
      }
      console.log("Receiving return failed with status " + response.statusCode);
      res.status(502).json({message: "Could not mark the return received right now. Please try again."});
    });
  });

  /* For tests: forget failed sign-ins. */
  app.resetThrottle = function () {
    failures = {};
  };

  module.exports = app;
}());
