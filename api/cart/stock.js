(function (){
  'use strict';

  var async     = require("async")
    , request   = require("request")
    , endpoints = require("../endpoints")

  /* ---- Stock ----
   * The catalogue's `count` is the stock. These checks stop shoppers putting more in the basket than is in
   * stock; checkout re-checks for real (orders reserves the stock all-or-nothing), since stock can change
   * between adding and ordering. Shared by the basket (api/cart) and the wishlist's "move to cart". */

  var stock = {};

  // A refusal the shopper should see: {status, message} travels through the waterfall's error slot.
  stock.refusal = function (status, message) {
    return {refusal: true, status: status, message: message};
  };

  // null when `wanted` is fine; otherwise the message. Unknown stock (no count) is left to checkout.
  stock.stockProblem = function (item, wanted) {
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
  };

  stock.fetchCatalogueItem = function (id, callback) {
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
        // The basket treats any failed lookup as "gone" (as it always has); catalogueNotFound lets the
        // wishlist tell a sock that really is gone apart from the catalogue being down. The catalogue means
        // to answer 404 for an unknown id but in practice answers 500 with {"error":"Do: not found"} (its
        // go-kit transport wraps the error, prefixing "Do: ", before encodeError compares it), so both
        // count as "gone".
        var refusal = stock.refusal(404, "This sock is no longer available.");
        refusal.catalogueStatus = response.statusCode;
        refusal.catalogueNotFound = response.statusCode === 404
          || !!(item && typeof item.error === "string" && /(^|: )not found$/.test(item.error));
        return callback(refusal);
      }
      callback(null, item);
    });
  };

  // How many of this sock are already in the basket (0 if none or the cart can't be read).
  stock.quantityInCart = function (custId, itemId, callback) {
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
  };

  /* Puts one more of the sock `itemId` in `custId`'s basket, unless that would exceed the stock.
   * callback(err, statusCode): err is a refusal (409 stock, 404 gone) or a transport error;
   * otherwise statusCode is carts' answer (201 when added). */
  stock.addOneToCart = function (custId, itemId, callback) {
    async.waterfall([
        function (next) {
          stock.fetchCatalogueItem(itemId, next);
        },
        function (item, next) {
          stock.quantityInCart(custId, item.id, function (inCart) {
            var problem = stock.stockProblem(item, inCart + 1);
            if (problem) {
              return next(stock.refusal(409, problem));
            }
            next(null, item);
          });
        },
        function (item, next) {
          var options = {
            uri: endpoints.cartsUrl + "/" + custId + "/items",
            json: true,
            body: {itemId: item.id, unitPrice: item.price}
          };
          console.log("POST to carts: " + options.uri + " body: " + JSON.stringify(options.body));
          request.post(options, function (error, response, body) {
            if (error) {
              return next(error);
            }
            next(null, response.statusCode);
          });
        }
    ], callback);
  };

  module.exports = stock;
}());
