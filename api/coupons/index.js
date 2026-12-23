(function (){
  'use strict';

  var express   = require("express")
    , request   = require("request")
    , endpoints = require("../endpoints")
    , helpers   = require("../../helpers")
    , app       = express()

  var MAX_CODE_LENGTH = 64;

  function loggedInCustomer(req) {
    return req.cookies.logged_in && req.session.customerId ? req.session.customerId : null;
  }

  /* Forwards an orders pricing response: 200 as-is, 406 with only its message (plus reason "basket" when the
   * basket itself was refused, e.g. a quantity below 1, so the page doesn't drop the coupon for it), anything
   * else as a generic 502. Exception names from orders are never passed to the browser. */
  function forwardQuote(res, failureMessage) {
    return function (error, response, body, next) {
      if (response.statusCode === 200) {
        return res.status(200).json(body);
      }
      if (response.statusCode === 406) {
        var refused = {message: (body && body.message) || "This coupon cannot be used."};
        if (body && typeof body.exception === "string" && /InvalidBasketException$/.test(body.exception)) {
          refused.reason = "basket";
        }
        return res.status(406).json(refused);
      }
      console.log("Pricing request failed with status " + response.statusCode + ": " + JSON.stringify(body));
      res.status(502).json({message: failureMessage});
    };
  }

  /* Previews a coupon against the logged-in customer's cart.
   *
   * Only these quote routes are exposed to the browser; the coupon admin endpoints on the
   * orders service are deliberately not proxied. The customer and cart come from the
   * session, never from the request, and orders works out the prices itself (Premium
   * members get their 10% first and the coupon applies to the rest).
   *
   * Body: {"code": "SAVE10"}
   * 200:  {code, type, value, subtotal, premium, memberDiscount, discount, shipping, shippingDiscount, total, savings}
   * 406:  {message} when the coupon cannot be used
   */
  app.post("/coupons/quote", function (req, res, next) {
    var customerId = loggedInCustomer(req);
    if (!customerId) {
      return res.status(401).json({message: "You must be logged in to use a coupon."});
    }

    var code = req.body && typeof req.body.code === "string" ? req.body.code.trim() : "";
    if (!code || code.length > MAX_CODE_LENGTH) {
      return res.status(400).json({message: "Please enter a coupon code."});
    }

    var options = {
      uri: endpoints.ordersUrl + "/coupons/quote",
      json: true,
      body: {
        code: code,
        customerId: customerId,
        items: endpoints.cartsUrl + "/" + customerId + "/items",
        currency: helpers.currencyOf(req)
      }
    };
    var forward = forwardQuote(res, "Could not check the coupon right now. Please try again.");
    request.post(options, function (error, response, body) {
      if (error) {
        return next(error);
      }
      forward(error, response, body);
    });
  });

  /* Prices the basket exactly as checkout will: Premium 10% and free shipping for members,
   * then the optional coupon, then any loyalty points. Logged-out shoppers are priced as
   * non-members on their session cart and cannot use a coupon or points.
   *
   * Body: {"coupon": "SAVE10", "points": 500}   (both optional; points = at most this many)
   * 200:  {subtotal, premium, memberDiscount, couponCode, couponType, couponValue, discount,
   *        shipping, shippingDiscount, total, savings,
   *        pointsBalance, pointsRedeemed, pointsDiscount, pointsEarned}
   * 400:  points that aren't a whole number from 0 up
   * 406:  {message} when the coupon cannot be used
   */
  app.post("/pricing/quote", function (req, res, next) {
    var customerId = loggedInCustomer(req);
    var coupon = req.body && typeof req.body.coupon === "string" ? req.body.coupon.trim() : "";
    if (coupon && !customerId) {
      return res.status(401).json({message: "You must be logged in to use a coupon."});
    }
    var points = helpers.pointsFrom(req.body);
    if (points === null) {
      return res.status(400).json({message: "Please enter a whole number of points."});
    }
    if (points > 0 && !customerId) {
      return res.status(401).json({message: "You must be logged in to use your points."});
    }
    if (coupon.length > MAX_CODE_LENGTH) {
      return res.status(400).json({message: "Please enter a valid coupon code."});
    }
    var cartId = customerId || req.session.id;
    if (!cartId) {
      return res.status(400).json({message: "No basket."});
    }

    // Priced in the shopper's currency (from the session/cookie, never a rate from the browser).
    var body = {items: endpoints.cartsUrl + "/" + cartId + "/items", currency: helpers.currencyOf(req)};
    if (customerId) {
      body.customerId = customerId;
    }
    if (coupon) {
      body.coupon = coupon;
    }
    if (points > 0) {
      body.points = points;
    }
    var forward = forwardQuote(res, "Could not price the basket right now. Please try again.");
    request.post({uri: endpoints.ordersUrl + "/pricing/quote", json: true, body: body}, function (error, response, resBody) {
      if (error) {
        return next(error);
      }
      forward(error, response, resBody);
    });
  });

  module.exports = app;
}());
