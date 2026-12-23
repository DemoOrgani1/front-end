(function (){
  'use strict';

  var async     = require("async")
    , express   = require("express")
    , request   = require("request")
    , endpoints = require("../endpoints")
    , helpers   = require("../../helpers")
    , stock     = require("../cart/stock")
    , app       = express()

  /* The logged-in customer's wishlist: socks saved for later, stored by the carts service.
   *
   * The customer id always comes from the session; anything in the URL, query or body is ignored,
   * so a shopper can only see or change their own wishlist. Guests get 401.
   * The POSTs only accept JSON (415 otherwise): a cross-site HTML form can't send JSON.
   *
   * GET    /wishlist           -> [{id, name, price, imageUrl, count, available, reason}], newest first
   * POST   /wishlist {id}      -> 201 saved, 200 already saved, 404 not in the catalogue
   * DELETE /wishlist/:id       -> 202
   * POST   /wishlist/:id/move  -> 201 now in the basket (and off the wishlist);
   *                               409/404 {message} refused for stock, the wishlist is left as it was
   */

  // Catalogue ids are UUIDs; anything else is refused before it reaches another service's URL.
  var ITEM_ID = /^[A-Za-z0-9-]{1,64}$/;

  function wishlistUrl(customerId) {
    return endpoints.wishlistsUrl + "/" + encodeURIComponent(customerId);
  }

  function itemUrl(customerId, itemId) {
    return wishlistUrl(customerId) + "/items/" + encodeURIComponent(itemId);
  }

  function withCustomer(handler) {
    return function (req, res, next) {
      if (!req.cookies.logged_in || !req.session.customerId) {
        return res.status(401).json({message: "Log in to use your wishlist."});
      }
      handler(req, res, next, req.session.customerId);
    };
  }

  function jsonOnly(req, res) {
    if (!req.is("application/json")) {
      res.status(415).json({message: "Wishlist changes need a JSON request."});
      return false;
    }
    return true;
  }

  function validId(id) {
    return typeof id === "string" && ITEM_ID.test(id);
  }

  function refused(res, err) {
    return res.status(err.status).json({message: err.message});
  }

  /* One wishlist entry, filled in from the catalogue. A sock the catalogue no longer has, or that is
   * sold out, is still listed (the customer saved it) but marked unavailable with the reason. */
  function describe(entry, callback) {
    stock.fetchCatalogueItem(entry.itemId, function (err, item) {
      if (err && err.refusal && err.catalogueNotFound) {
        return callback(null, {id: entry.itemId, name: null, price: null, imageUrl: [], count: 0,
                               available: false, reason: "No longer available"});
      }
      if (err) {
        // The catalogue is down or answered nonsense: say so, rather than mark every sock as gone.
        return callback(err);
      }
      var soldOut = typeof item.count === "number" && item.count <= 0;
      callback(null, {id: item.id, name: item.name, price: item.price, imageUrl: item.imageUrl || [],
                      count: item.count, available: !soldOut, reason: soldOut ? "Out of stock" : null});
    });
  }

  app.get("/wishlist", withCustomer(function (req, res, next, customerId) {
    request.get({uri: wishlistUrl(customerId), json: true}, function (error, response, body) {
      if (error) {
        return next(helpers.upstreamError("wishlist", null));
      }
      if (response.statusCode !== 200 || !Array.isArray(body)) {
        console.log("Wishlist request failed with status " + response.statusCode);
        return next(helpers.upstreamError("wishlist", response.statusCode));
      }
      var entries = body.filter(function (e) { return e && validId(e.itemId); });
      async.mapLimit(entries, 5, describe, function (err, items) {
        if (err) {
          return next(helpers.upstreamError("catalogue", null));
        }
        res.status(200).json(items);
      });
    });
  }));

  app.post("/wishlist", withCustomer(function (req, res, next, customerId) {
    if (!jsonOnly(req, res)) {
      return;
    }
    var id = req.body && req.body.id;
    if (!validId(id)) {
      return res.status(400).json({message: "Must pass the id of a sock to save."});
    }
    stock.fetchCatalogueItem(id, function (err, item) {
      if (err && err.refusal && err.catalogueNotFound) {
        return refused(res, err);
      }
      if (err) {
        return next(helpers.upstreamError("catalogue", err.catalogueStatus || null));
      }
      request.put({uri: itemUrl(customerId, item.id), json: true}, function (error, response) {
        if (error) {
          return next(helpers.upstreamError("wishlist", null));
        }
        if (response.statusCode === 201 || response.statusCode === 200) {
          return res.status(response.statusCode).json({id: item.id, saved: true});
        }
        console.log("Saving to wishlist failed with status " + response.statusCode);
        next(helpers.upstreamError("wishlist", response.statusCode));
      });
    });
  }));

  app.delete("/wishlist/:id", withCustomer(function (req, res, next, customerId) {
    if (!validId(req.params.id)) {
      return res.status(404).json({message: "That sock isn't on your wishlist."});
    }
    request.del({uri: itemUrl(customerId, req.params.id), json: true}, function (error, response) {
      if (error) {
        return next(helpers.upstreamError("wishlist", null));
      }
      if (response.statusCode !== 202) {
        console.log("Removing from wishlist failed with status " + response.statusCode);
        return next(helpers.upstreamError("wishlist", response.statusCode));
      }
      helpers.respondStatus(res, 202);
    });
  }));

  app.post("/wishlist/:id/move", withCustomer(function (req, res, next, customerId) {
    if (!jsonOnly(req, res)) {
      return;
    }
    var id = req.params.id;
    if (!validId(id)) {
      return res.status(404).json({message: "That sock isn't on your wishlist."});
    }
    // Same stock check as "Add to cart"; a refusal leaves the wishlist untouched.
    stock.addOneToCart(customerId, id, function (err, statusCode) {
      if (err && err.refusal && (err.status === 409 || err.catalogueNotFound)) {
        return refused(res, err);
      }
      if (err) {
        // Catalogue or carts unreachable: nothing changed, and the shopper can try again.
        return next(helpers.upstreamError(err.refusal ? "catalogue" : "carts", err.catalogueStatus || null));
      }
      if (statusCode !== 201) {
        return next(helpers.upstreamError("carts", statusCode));
      }
      request.del({uri: itemUrl(customerId, id), json: true}, function (error, response) {
        if (error || response.statusCode !== 202) {
          // The sock is in the basket, which is what matters; it can be removed from the wishlist by hand.
          console.log("Moved " + id + " to the basket but could not remove it from the wishlist: "
                      + (error || response.statusCode));
          return res.status(201).json({id: id, movedToCart: true, removedFromWishlist: false});
        }
        res.status(201).json({id: id, movedToCart: true, removedFromWishlist: true});
      });
    });
  }));

  module.exports = app;
}());
