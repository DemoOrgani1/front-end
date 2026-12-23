(function (){
  'use strict';

  var express   = require("express")
    , request   = require("request")
    , endpoints = require("../endpoints")
    , helpers   = require("../../helpers")
    , app       = express()

  /* Loyalty points of the logged-in customer only, read-only.
   *
   * The customer id always comes from the session; anything in the URL, query or body is ignored, so a shopper
   * can only see their own points. Points only move through checkout and cancellation.
   *
   * GET /loyalty -> {customerId, balance, balanceValue, currency, pointsPerDollar, pointsPerDollarOff,
   *                  recent: [{orderId, type, points, date}]}
   */
  app.get("/loyalty", function (req, res, next) {
    if (!req.cookies.logged_in || !req.session.customerId) {
      return res.status(401).json({message: "You must be logged in to see your points."});
    }
    var uri = endpoints.ordersUrl + "/loyalty/" + encodeURIComponent(req.session.customerId)
      + "?currency=" + helpers.currencyOf(req);
    request.get({uri: uri, json: true}, function (error, response, body) {
      if (error) {
        console.log("Loyalty request failed: " + error);
        return res.status(502).json({message: "Could not load your points right now. Please try again."});
      }
      if (response.statusCode === 200) {
        return res.status(200).json(body);
      }
      console.log("Loyalty request failed with status " + response.statusCode + ": " + JSON.stringify(body));
      res.status(502).json({message: "Could not load your points right now. Please try again."});
    });
  });

  module.exports = app;
}());
