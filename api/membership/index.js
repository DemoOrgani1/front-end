(function (){
  'use strict';

  var express   = require("express")
    , request   = require("request")
    , endpoints = require("../endpoints")
    , helpers   = require("../../helpers")
    , app       = express()

  /* Premium membership for the logged-in customer only.
   *
   * The customer id always comes from the session; anything in the URL, query or body is ignored,
   * so a shopper can only see or change their own membership.
   *
   * GET    /membership  -> {customerId, premium, joinedAt, cancelledAt, premiumSavings, totalSavings, memberOrders}
   * POST   /membership  -> join (free), returns the new status
   * DELETE /membership  -> cancel, returns the new status
   */
  function withCustomer(handler) {
    return function (req, res, next) {
      if (!req.cookies.logged_in || !req.session.customerId) {
        return res.status(401).json({message: "You must be logged in to manage Premium membership."});
      }
      // Savings are reported in the shopper's currency.
      handler(req, res, next, endpoints.ordersUrl + "/memberships/" + encodeURIComponent(req.session.customerId)
        + "?currency=" + helpers.currencyOf(req));
    };
  }

  function relay(res, next) {
    return function (error, response, body) {
      if (error) {
        return next(error);
      }
      if (response.statusCode === 200) {
        return res.status(200).json(body);
      }
      console.log("Membership request failed with status " + response.statusCode + ": " + JSON.stringify(body));
      res.status(502).json({message: "Could not reach Premium membership right now. Please try again."});
    };
  }

  app.get("/membership", withCustomer(function (req, res, next, uri) {
    request.get({uri: uri, json: true}, relay(res, next));
  }));

  app.post("/membership", withCustomer(function (req, res, next, uri) {
    request.put({uri: uri, json: true}, relay(res, next));
  }));

  app.delete("/membership", withCustomer(function (req, res, next, uri) {
    request.del({uri: uri, json: true}, relay(res, next));
  }));

  module.exports = app;
}());
