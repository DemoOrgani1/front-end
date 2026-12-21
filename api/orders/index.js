(function (){
  'use strict';

  var async     = require("async")
    , express   = require("express")
    , request   = require("request")
    , endpoints = require("../endpoints")
    , helpers   = require("../../helpers")
    , app       = express()

  app.get("/orders", function (req, res, next) {
    console.log("Request received with body: " + JSON.stringify(req.body));
    var logged_in = req.cookies.logged_in;
    if (!logged_in) {
      throw new Error("User not logged in.");
      return
    }

    var custId = req.session.customerId;
    async.waterfall([
        function (callback) {
          request(endpoints.ordersUrl + "/orders/search/customerId?sort=date&custId=" + custId, function (error, response, body) {
            if (error) {
              return callback(error);
            }
            console.log("Received response: " + JSON.stringify(body));
            if (response.statusCode == 404) {
              console.log("No orders found for user: " + custId);
              return callback(null, []);
            }
            var data = helpers.parseJson(body);
            if (response.statusCode !== 200 || !data) {
              return callback(helpers.upstreamError("orders", response.statusCode));
            }
            callback(null, (data._embedded && data._embedded.customerOrders) || []);
          });
        }
    ],
    function (err, result) {
      if (err) {
        return next(err);
      }
      helpers.respondStatusBody(res, 201, JSON.stringify(result));
    });
  });

  var ORDER_ID = /^[0-9a-f]{24}$/;

  /* One of the shopper's own orders. Only a 24-hex order id is accepted (so nothing like
   * /orders/%2e%2e/coupons or /orders/search/... reaches the orders service), the shopper must be
   * logged in, and another customer's order looks exactly like a missing one (404).
   * 200 {order}, 401 logged out, 404 not found / not theirs, 502 orders failed. */
  app.get("/orders/*", function (req, res, next) {
    var path = req.url.toString().split("?")[0];
    var id = path.substring("/orders/".length);
    // Anything that isn't an order id is 404 whether or not the shopper is logged in.
    if (!ORDER_ID.test(id)) {
      return res.status(404).json({message: "Order not found."});
    }
    if (!req.cookies.logged_in || !req.session.customerId) {
      return res.status(401).json({message: "You must be logged in to see an order."});
    }
    request.get(endpoints.ordersUrl + "/orders/" + id, function (error, response, body) {
      if (error) {
        console.log("Order lookup failed: " + error);
        return res.status(502).json({message: "Could not load the order right now. Please try again."});
      }
      if (response.statusCode === 404) {
        return res.status(404).json({message: "Order not found."});
      }
      var order = helpers.parseJson(body);
      if (response.statusCode !== 200 || !order) {
        console.log("Order lookup failed with status " + response.statusCode);
        return res.status(502).json({message: "Could not load the order right now. Please try again."});
      }
      if (order.customerId !== req.session.customerId) {
        return res.status(404).json({message: "Order not found."});
      }
      res.status(200).json(order);
    });
  });

  /* The shopper cancels their own order while it is still Placed; its stock goes back.
   * The customer always comes from the session; orders refuses (404) an order that isn't theirs.
   * Only JSON requests are accepted (415 otherwise): a cross-site HTML form can't send JSON.
   * 200 {order}, 401 logged out, 404 not found/not theirs, 409 {message} already shipped or cancelled. */
  app.post("/orders/:id/cancel", function (req, res, next) {
    if (!req.cookies.logged_in || !req.session.customerId) {
      return res.status(401).json({message: "You must be logged in to cancel an order."});
    }
    if (!req.is("application/json")) {
      return res.status(415).json({message: "Cancelling an order needs a JSON request."});
    }
    if (!ORDER_ID.test(req.params.id)) {
      return res.status(404).json({message: "Order not found."});
    }
    var options = {
      uri: endpoints.ordersUrl + "/orders/" + req.params.id + "/cancel",
      json: true,
      body: {customerId: req.session.customerId}
    };
    request.post(options, function (error, response, body) {
      if (error) {
        return next(error);
      }
      if (response.statusCode === 200) {
        return res.status(200).json(body);
      }
      if (response.statusCode === 404) {
        return res.status(404).json({message: "Order not found."});
      }
      if (response.statusCode === 409) {
        return res.status(409).json({message: (body && body.message) || "This order can't be cancelled."});
      }
      console.log("Cancel failed with status " + response.statusCode + ": " + JSON.stringify(body));
      res.status(502).json({message: "Could not cancel the order right now. Please try again."});
    });
  });

  app.post("/orders", function(req, res, next) {
    console.log("Request received with body: " + JSON.stringify(req.body));
    var logged_in = req.cookies.logged_in;
    if (!logged_in) {
      throw new Error("User not logged in.");
      return
    }

    var custId = req.session.customerId;

    async.waterfall([
        function (callback) {
          request.get(endpoints.customersUrl + "/" + custId, function (error, response, body) {
            if (error) {
              callback(error);
              return;
            }
            console.log("Received response: " + JSON.stringify(body));
            var jsonBody = helpers.parseJson(body);
            if (response.statusCode !== 200 || !jsonBody || !jsonBody._links || !jsonBody._links.customer
                || !jsonBody._links.addresses || !jsonBody._links.cards) {
              return callback(helpers.upstreamError("user", response.statusCode));
            }
            var customerlink = jsonBody._links.customer.href;
            var addressLink = jsonBody._links.addresses.href;
            var cardLink = jsonBody._links.cards.href;
            var order = {
              "customer": customerlink,
              "address": null,
              "card": null,
              "items": endpoints.cartsUrl + "/" + custId + "/items"
            };
            // Optional coupon; orders validates it (and rejects unknown codes) before taking payment.
            var coupon = req.body && typeof req.body.coupon === "string" ? req.body.coupon.trim() : "";
            if (coupon) {
              order.coupon = coupon;
            }
            callback(null, order, addressLink, cardLink);
          });
        },
        function (order, addressLink, cardLink, callback) {
          async.parallel([
              function (callback) {
                console.log("GET Request to: " + addressLink);
                request.get(addressLink, function (error, response, body) {
                  if (error) {
                    callback(error);
                    return;
                  }
                  console.log("Received response: " + JSON.stringify(body));
                  var jsonBody = helpers.parseJson(body);
                  if (jsonBody && jsonBody.status_code !== 500 && jsonBody._embedded && jsonBody._embedded.address
                      && jsonBody._embedded.address[0] != null) {
                    order.address = jsonBody._embedded.address[0]._links.self.href;
                  }
                  callback();
                });
              },
              function (callback) {
                console.log("GET Request to: " + cardLink);
                request.get(cardLink, function (error, response, body) {
                  if (error) {
                    callback(error);
                    return;
                  }
                  console.log("Received response: " + JSON.stringify(body));
                  var jsonBody = helpers.parseJson(body);
                  if (jsonBody && jsonBody.status_code !== 500 && jsonBody._embedded && jsonBody._embedded.card
                      && jsonBody._embedded.card[0] != null) {
                    order.card = jsonBody._embedded.card[0]._links.self.href;
                  }
                  callback();
                });
              }
          ], function (err, result) {
            if (err) {
              callback(err);
              return;
            }
            console.log(result);
            callback(null, order);
          });
        },
        function (order, callback) {
          var options = {
            uri: endpoints.ordersUrl + '/orders',
            method: 'POST',
            json: true,
            body: order
          };
          console.log("Posting Order: " + JSON.stringify(order));
          request.post(options, function (error, response, body) {
            if (error) {
              return callback(error);
            }
            console.log("Order response: " + JSON.stringify(response));
            console.log("Order response: " + JSON.stringify(body));
            callback(null, response.statusCode, body);
          });
        }
    ],
    function (err, status, result) {
      if (err) {
        return next(err);
      }
      helpers.respondStatusBody(res, status, JSON.stringify(result));
    });
  });

  module.exports = app;
}());
