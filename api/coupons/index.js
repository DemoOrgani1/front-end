(function (){
  'use strict';

  var express   = require("express")
    , request   = require("request")
    , endpoints = require("../endpoints")
    , app       = express()

  var MAX_CODE_LENGTH = 64;

  /* Previews a coupon against the logged-in customer's cart.
   *
   * Only this route is exposed to the browser; the coupon admin endpoints on the
   * orders service are deliberately not proxied. The cart is identified from the
   * session, never from the request, and orders works out the subtotal itself.
   *
   * Body: {"code": "SAVE10"}
   * 200:  {code, type, value, subtotal, discount, shipping, total}
   * 406:  {message} when the coupon cannot be used
   */
  app.post("/coupons/quote", function (req, res, next) {
    if (!req.cookies.logged_in || !req.session.customerId) {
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
        items: endpoints.cartsUrl + "/" + req.session.customerId + "/items"
      }
    };
    request.post(options, function (error, response, body) {
      if (error) {
        return next(error);
      }
      if (response.statusCode === 200) {
        return res.status(200).json(body);
      }
      if (response.statusCode === 406) {
        return res.status(406).json({message: (body && body.message) || "This coupon cannot be used."});
      }
      console.log("Coupon quote failed with status " + response.statusCode + ": " + JSON.stringify(body));
      res.status(502).json({message: "Could not check the coupon right now. Please try again."});
    });
  });

  module.exports = app;
}());
