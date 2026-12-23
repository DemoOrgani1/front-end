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

  /* The shopper's returns for one of their orders, and what can still be returned until when.
   * Registered before GET /orders/* so it isn't read as an order id. The customer always comes from the session;
   * orders answers 404 for an order that isn't theirs.
   * 200 {returns, returnable, returnableUntil, remaining}, 401 logged out, 404 not found/not theirs, 502 orders failed. */
  app.get("/orders/:id/returns", function (req, res, next) {
    if (!ORDER_ID.test(req.params.id)) {
      return res.status(404).json({message: "Order not found."});
    }
    if (!req.cookies.logged_in || !req.session || !req.session.customerId) {
      return res.status(401).json({message: "You must be logged in to see your returns."});
    }
    var uri = endpoints.ordersUrl + "/orders/" + req.params.id + "/returns?customerId="
        + encodeURIComponent(req.session.customerId);
    request.get(uri, function (error, response, body) {
      if (error) {
        console.log("Returns lookup failed: " + error);
        return res.status(502).json({message: "Could not load your returns right now. Please try again."});
      }
      if (response.statusCode === 404) {
        return res.status(404).json({message: "Order not found."});
      }
      var summary = helpers.parseJson(body);
      if (response.statusCode !== 200 || !summary) {
        console.log("Returns lookup failed with status " + response.statusCode);
        return res.status(502).json({message: "Could not load your returns right now. Please try again."});
      }
      res.status(200).json(summary);
    });
  });

  var RETURN_TYPES = ["REFUND", "REPLACEMENT"];
  var RETURN_ID = /^[0-9a-f]{24}-R[0-9]{1,6}$/;

  /* The shopper cancels their own return while it is still requested (nothing sent back yet): socks set aside for a
   * replacement go back into stock and the items can be returned again. Customer from the session; JSON only (415).
   * 200 {return}, 401 logged out, 404 not found/not theirs, 409 {message} already received or ended. */
  app.post("/orders/:id/returns/:returnId/cancel", function (req, res, next) {
    if (!req.cookies.logged_in || !req.session || !req.session.customerId) {
      return res.status(401).json({message: "You must be logged in to cancel a return."});
    }
    if (!req.is("application/json")) {
      return res.status(415).json({message: "Cancelling a return needs a JSON request."});
    }
    if (!ORDER_ID.test(req.params.id) || !RETURN_ID.test(req.params.returnId)
        || req.params.returnId.indexOf(req.params.id + "-R") !== 0) {
      return res.status(404).json({message: "Return not found."});
    }
    var options = {
      uri: endpoints.ordersUrl + "/orders/" + req.params.id + "/returns/" + req.params.returnId + "/cancel",
      json: true,
      body: {customerId: req.session.customerId}
    };
    request.post(options, function (error, response, result) {
      if (error) {
        console.log("Return cancel failed: " + error);
        return res.status(502).json({message: "Could not cancel the return right now. Please try again."});
      }
      if (response.statusCode === 200) {
        return res.status(200).json(result);
      }
      if (response.statusCode === 404) {
        return res.status(404).json({message: "Return not found."});
      }
      if (response.statusCode === 409) {
        return res.status(409).json({message: shopperMessage(result, "This return can't be cancelled.")});
      }
      console.log("Return cancel failed with status " + response.statusCode);
      res.status(502).json({message: "Could not cancel the return right now. Please try again."});
    });
  });

  /* orders' own refusal message, or the fallback when the message is the framework's (e.g. a JSON parse error
   * naming internal classes), which a shopper should never see. */
  function shopperMessage(result, fallback) {
    var message = result && typeof result.message === "string" ? result.message : "";
    if (!message || message.length > 300 || /works\.weave|Could not read|Exception|reference chain/.test(message)) {
      return fallback;
    }
    return message;
  }

  /* The shopper returns some socks from their delivered order, for a refund or a replacement.
   * Body {type: "REFUND"|"REPLACEMENT", reason?, lines: [{itemId, quantity}]}. Only those fields are passed on, and
   * the customer comes from the session. Only JSON requests are accepted (415 otherwise): a cross-site HTML form
   * can't send JSON. 201 {return}, 400 {message} malformed, 401 logged out, 404 not found/not theirs,
   * 409 {message} not delivered, window closed, already returned or out of stock for a replacement.
   * Marking a return received is staff-only and deliberately not proxied. */
  app.post("/orders/:id/returns", function (req, res, next) {
    if (!req.cookies.logged_in || !req.session || !req.session.customerId) {
      return res.status(401).json({message: "You must be logged in to return items."});
    }
    if (!req.is("application/json")) {
      return res.status(415).json({message: "Returning items needs a JSON request."});
    }
    if (!ORDER_ID.test(req.params.id)) {
      return res.status(404).json({message: "Order not found."});
    }
    var body = req.body || {};
    if (RETURN_TYPES.indexOf(body.type) === -1) {
      return res.status(400).json({message: "Choose a refund or a replacement."});
    }
    if (body.reason !== undefined && body.reason !== null && (typeof body.reason !== "string" || body.reason.length > 500)) {
      return res.status(400).json({message: "Please keep the reason under 500 characters."});
    }
    if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 50) {
      return res.status(400).json({message: "Choose at least one sock to return."});
    }
    var lines = [];
    for (var i = 0; i < body.lines.length; i++) {
      var line = body.lines[i] || {};
      // At most 1000, as orders allows: a larger number would fail orders' JSON parsing instead.
      if (typeof line.itemId !== "string" || typeof line.quantity !== "number" || !isFinite(line.quantity)
          || line.quantity % 1 !== 0 || line.quantity < 1 || line.quantity > 1000) {
        return res.status(400).json({message: "Each sock to return needs a whole quantity of at least 1."});
      }
      lines.push({itemId: line.itemId, quantity: line.quantity});
    }
    var options = {
      uri: endpoints.ordersUrl + "/orders/" + req.params.id + "/returns",
      json: true,
      body: {customerId: req.session.customerId, type: body.type, reason: body.reason || null, lines: lines}
    };
    request.post(options, function (error, response, result) {
      if (error) {
        console.log("Return request failed: " + error);
        return res.status(502).json({message: "Could not request the return right now. Please try again."});
      }
      if (response.statusCode === 201) {
        return res.status(201).json(result);
      }
      if (response.statusCode === 404) {
        return res.status(404).json({message: "Order not found."});
      }
      if (response.statusCode === 400 || response.statusCode === 409) {
        return res.status(response.statusCode).json({message: shopperMessage(result, "These items can't be returned.")});
      }
      console.log("Return request failed with status " + response.statusCode + ": " + JSON.stringify(result));
      res.status(502).json({message: "Could not request the return right now. Please try again."});
    });
  });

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

  /* The shopper cancels their own order while it is still Confirmed; its stock goes back.
   * The customer always comes from the session; orders refuses (404) an order that isn't theirs.
   * Only JSON requests are accepted (415 otherwise): a cross-site HTML form can't send JSON.
   * 200 {order}, 401 logged out, 404 not found/not theirs, 409 {message} still pending, shipped, delivered or
   * cancelled. Marking an order shipped or delivered is staff-only and deliberately not proxied. */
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
    // The basket: orders reads the lines and prices from carts.
    placeOrder(req, res, next, function (order) {
      order.items = endpoints.cartsUrl + "/" + custId + "/items";
    });
  });

  var SOCK_ID = /^[A-Za-z0-9_-]{1,64}$/;

  /* "Buy now": orders one sock straight away; the shopper's basket is neither read nor changed. orders prices
   * the sock from the catalogue (never from this request) and applies Premium, currency, coupon and points as
   * at basket checkout. Only JSON requests are accepted (415 otherwise): a cross-site HTML form can't send JSON.
   * Body {id, quantity, coupon?, points?}. 201 {order}, 400 {message} bad id/quantity/points, 401 logged out;
   * orders' own refusals (406 stock/coupon, 503) are passed on. */
  app.post("/orders/buy-now", function (req, res, next) {
    if (!req.cookies.logged_in || !req.session || !req.session.customerId) {
      return res.status(401).json({message: "You must be logged in to place an order."});
    }
    if (!req.is("application/json")) {
      return res.status(415).json({message: "Buying needs a JSON request."});
    }
    var body = req.body || {};
    if (typeof body.id !== "string" || !SOCK_ID.test(body.id)) {
      return res.status(400).json({message: "Choose a sock to buy."});
    }
    var quantity = body.quantity === undefined ? 1 : body.quantity;
    if (typeof quantity !== "number" || !isFinite(quantity) || quantity % 1 !== 0 || quantity < 1) {
      return res.status(400).json({message: "Quantity must be a whole number of at least 1."});
    }
    placeOrder(req, res, next, function (order) {
      order.lineItems = [{itemId: body.id, quantity: quantity}];
    });
  });

  /* Looks up the customer's links, address and card, then posts the order to orders and passes its answer on.
   * setItems(order) says what is ordered: a basket (items) or socks named directly (lineItems). */
  function placeOrder(req, res, next, setItems) {
    var custId = req.session.customerId;
    // Optional loyalty points to spend (at most this many); orders caps them and checks the balance.
    var points = helpers.pointsFrom(req.body);
    if (points === null) {
      return res.status(400).json({message: "Please enter a whole number of points."});
    }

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
              "card": null
            };
            setItems(order);
            // Optional coupon; orders validates it (and rejects unknown codes) before taking payment.
            var coupon = req.body && typeof req.body.coupon === "string" ? req.body.coupon.trim() : "";
            if (coupon) {
              order.coupon = coupon;
            }
            if (points > 0) {
              order.points = points;
            }
            // Priced, charged and recorded in the shopper's currency (session/cookie, never from the request).
            order.currency = helpers.currencyOf(req);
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
  }

  module.exports = app;
}());
