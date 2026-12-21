(function (){
  'use strict';

  var async     = require("async")
    , express   = require("express")
    , request   = require("request")
    , helpers   = require("../../helpers")
    , endpoints = require("../endpoints")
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
   * The catalogue's `count` is the stock. These checks stop shoppers putting more in the basket than is in
   * stock; checkout re-checks for real (orders reserves the stock all-or-nothing), since stock can change
   * between adding and ordering. */

  // A refusal the shopper should see: {status, message} travels through the waterfall's error slot.
  function refusal(status, message) {
    return {refusal: true, status: status, message: message};
  }

  // null when `wanted` is fine; otherwise the message. Unknown stock (no count) is left to checkout.
  function stockProblem(item, wanted) {
    if (typeof item.count !== "number") {
      return null;
    }
    if (item.count <= 0) {
      return item.name + " is out of stock.";
    }
    if (wanted > item.count) {
      return "Only " + item.count + " of " + item.name + " left.";
    }
    return null;
  }

  function fetchCatalogueItem(id, callback) {
    request.get(endpoints.catalogueUrl + "/catalogue/" + encodeURIComponent(id.toString()), function (error, response, body) {
      if (error) {
        return callback(error);
      }
      var item;
      try {
        item = JSON.parse(body);
      } catch (e) {
        item = null;
      }
      if (response.statusCode !== 200 || !item || !item.id) {
        return callback(refusal(404, "This sock is no longer available."));
      }
      callback(null, item);
    });
  }

  // How many of this sock are already in the basket (0 if none or the cart can't be read).
  function quantityInCart(custId, itemId, callback) {
    request.get(endpoints.cartsUrl + "/" + custId + "/items", function (error, response, body) {
      var quantity = 0;
      if (!error && response && response.statusCode === 200) {
        try {
          var items = JSON.parse(body);
          for (var i = 0; i < items.length; i++) {
            if (items[i] && items[i].itemId === itemId) {
              quantity += items[i].quantity || 0;
            }
          }
        } catch (e) {
          quantity = 0;
        }
      }
      callback(quantity);
    });
  }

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

    async.waterfall([
        function (callback) {
          fetchCatalogueItem(req.body.id, callback);
        },
        function (item, callback) {
          quantityInCart(custId, item.id, function (inCart) {
            var problem = stockProblem(item, inCart + 1);
            if (problem) {
              return callback(refusal(409, problem));
            }
            callback(null, item);
          });
        },
        function (item, callback) {
          var options = {
            uri: endpoints.cartsUrl + "/" + custId + "/items",
            json: true,
            body: {itemId: item.id, unitPrice: item.price}
          };
          console.log("POST to carts: " + options.uri + " body: " + JSON.stringify(options.body));
          request.post(options, function (error, response, body) {
            if (error) {
              callback(error)
                return;
            }
            callback(null, response.statusCode);
          });
        }
    ], finish(res, next, 201));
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
