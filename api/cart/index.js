(function (){
  'use strict';

  var async     = require("async")
    , express   = require("express")
    , request   = require("request")
    , helpers   = require("../../helpers")
    , endpoints = require("../endpoints")
    , stock     = require("./stock")
    , app       = express()

  // List items in cart for current logged in user.
  app.get("/cart", function (req, res, next) {
    console.log("Request received: " + req.url + ", " + req.query.custId);
    var custId = helpers.getCustomerId(req, app.get("env"));
    console.log("Customer ID: " + custId);
    request(endpoints.cartsUrl + "/" + custId + "/items", function (error, response, body) {
      if (error) {
        return next(error);
      }
      helpers.respondStatusBody(res, response.statusCode, body)
    });
  });

  // Delete cart
  app.delete("/cart", function (req, res, next) {
    var custId = helpers.getCustomerId(req, app.get("env"));
    console.log('Attempting to delete cart for user: ' + custId);
    var options = {
      uri: endpoints.cartsUrl + "/" + custId,
      method: 'DELETE'
    };
    request(options, function (error, response, body) {
      if (error) {
        return next(error);
      }
      console.log('User cart deleted with status: ' + response.statusCode);
      helpers.respondStatus(res, response.statusCode);
    });
  });

  // Delete item from cart
  app.delete("/cart/:id", function (req, res, next) {
    if (req.params.id == null) {
      return next(new Error("Must pass id of item to delete"), 400);
    }

    console.log("Delete item from cart: " + req.url);

    var custId = helpers.getCustomerId(req, app.get("env"));

    var options = {
      uri: endpoints.cartsUrl + "/" + custId + "/items/" + req.params.id.toString(),
      method: 'DELETE'
    };
    request(options, function (error, response, body) {
      if (error) {
        return next(error);
      }
      console.log('Item deleted with status: ' + response.statusCode);
      helpers.respondStatus(res, response.statusCode);
    });
  });

  /* ---- Stock ----
   * The stock checks live in ./stock.js, shared with the wishlist's "move to cart". */
  var refusal            = stock.refusal
    , stockProblem       = stock.stockProblem
    , fetchCatalogueItem = stock.fetchCatalogueItem

  function finish(res, next, expectedStatus) {
    return function (err, statusCode) {
      if (err && err.refusal) {
        return res.status(err.status).json({message: err.message});
      }
      if (err) {
        return next(err);
      }
      if (statusCode != expectedStatus) {
        return next(new Error("Unable to add to cart. Status code: " + statusCode))
      }
      helpers.respondStatus(res, statusCode);
    };
  }

  // Add new item to cart (one more of it). Refused with 409 when that would exceed the stock.
  app.post("/cart", function (req, res, next) {
    console.log("Attempting to add to cart: " + JSON.stringify(req.body));

    if (req.body.id == null) {
      next(new Error("Must pass id of item to add"), 400);
      return;
    }

    var custId = helpers.getCustomerId(req, app.get("env"));

    stock.addOneToCart(custId, req.body.id, finish(res, next, 201));
  });

// Update cart item
  app.post("/cart/update", function (req, res, next) {
    console.log("Attempting to update cart item: " + JSON.stringify(req.body));
    
    if (req.body.id == null) {
      next(new Error("Must pass id of item to update"), 400);
      return;
    }
    if (req.body.quantity == null) {
      next(new Error("Must pass quantity to update"), 400);
      return;
    }
    // Carts accepts any quantity; a negative one would make the basket total negative (orders now refuses
    // to price such baskets too). Only whole quantities of at least 1 are passed on.
    var quantity = Number(req.body.quantity);
    if (typeof req.body.quantity === "boolean" || isNaN(quantity) || quantity < 1 || quantity % 1 !== 0) {
      return res.status(400).json({message: "Quantity must be a whole number of at least 1."});
    }
    var custId = helpers.getCustomerId(req, app.get("env"));

    async.waterfall([
        function (callback) {
          fetchCatalogueItem(req.body.id, callback);
        },
        function (item, callback) {
          var problem = stockProblem(item, quantity);
          if (problem) {
            return callback(refusal(409, problem));
          }
          var options = {
            uri: endpoints.cartsUrl + "/" + custId + "/items",
            json: true,
            body: {itemId: item.id, quantity: quantity, unitPrice: item.price}
          };
          console.log("PATCH to carts: " + options.uri + " body: " + JSON.stringify(options.body));
          request.patch(options, function (error, response, body) {
            if (error) {
              callback(error)
                return;
            }
            callback(null, response.statusCode);
          });
        }
    ], finish(res, next, 202));
  });
  
  module.exports = app;
}());
