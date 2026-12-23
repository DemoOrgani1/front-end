(function (){
  'use strict';

  var express   = require("express")
    , request   = require("request")
    , endpoints = require("../endpoints")
    , helpers   = require("../../helpers")
    , app       = express()

  /* Currencies. Prices are stored in USD; orders converts them with fixed rates and charges in the shopper's
   * currency. The browser converts catalogue prices for display with the same rates and rule.
   *
   * GET  /currencies  -> {"default":"USD","currencies":[{"code","symbol","rate"}]}   (from orders, cached 60 s)
   * GET  /currency    -> {"currency":"EUR"}  the shopper's currency (session, else cookie, else USD)
   * POST /currency    {"currency":"EUR"} -> remembers it for the visit, the browser (1 year) and, when logged
   *                   in, the account. 400 for anything but USD, EUR, GBP, INR.
   */
  var CACHE_MS = 60 * 1000;
  var cached = null, cachedAt = 0;

  app.get("/currencies", function (req, res, next) {
    if (cached && Date.now() - cachedAt < CACHE_MS) {
      return res.status(200).json(cached);
    }
    request.get({uri: endpoints.ordersUrl + "/currencies", json: true}, function (error, response, body) {
      if (error || !response || response.statusCode !== 200 || !body || !Array.isArray(body.currencies)) {
        console.log("Currencies request failed: " + (error || (response && response.statusCode)));
        return res.status(502).json({message: "Could not load currencies right now."});
      }
      cached = body;
      cachedAt = Date.now();
      res.status(200).json(body);
    });
  });

  app.get("/currency", function (req, res) {
    res.status(200).json({currency: helpers.currencyOf(req)});
  });

  app.post("/currency", function (req, res) {
    var code = helpers.validCurrency(req.body && req.body.currency);
    if (!code) {
      return res.status(400).json({message: "Choose one of " + helpers.CURRENCIES.join(", ") + "."});
    }
    helpers.rememberCurrency(req, res, code);
    var customerId = req.cookies.logged_in && req.session.customerId;
    if (!customerId) {
      return res.status(200).json({currency: code});
    }
    // Remember it for the account too; the choice already applies to this visit if that fails.
    saveForAccount(customerId, code, function () {
      res.status(200).json({currency: code});
    });
  });

  function saveForAccount(customerId, code, done) {
    request.put({
      uri: endpoints.ordersUrl + "/currency-preferences/" + encodeURIComponent(customerId),
      json: true,
      body: {currency: code}
    }, function (error, response) {
      if (error || !response || response.statusCode !== 200) {
        console.log("Could not save the currency for the account: " + (error || (response && response.statusCode)));
      }
      done();
    });
  }

  /* After login: an account that chose a currency gets it back on this browser; otherwise a currency chosen on
   * this browser before logging in is saved to the account. Never fails the login. */
  app.syncAfterLogin = function (req, res, customerId, done) {
    request.get({
      uri: endpoints.ordersUrl + "/currency-preferences/" + encodeURIComponent(customerId),
      json: true
    }, function (error, response, body) {
      var saved = !error && response && response.statusCode === 200 && body ? helpers.validCurrency(body.currency) : null;
      var browser = helpers.currencyOf(req);
      if (saved && saved !== "USD") {
        helpers.rememberCurrency(req, res, saved);
        return done();
      }
      if (browser !== "USD") {
        return saveForAccount(customerId, browser, done);
      }
      done();
    });
  };

  module.exports = app;
}());
