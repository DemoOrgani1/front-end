(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , wishlist   = require("../../api/wishlist")
    , helpers    = require("../../helpers")
    , endpoints  = require("../../api/endpoints")

  var HOLY = "03fef6ac-1896-4ce8-bd69-b798f85c6e0b";
  var GONE = "a0a4f044-b040-410d-8ead-4de0446aec7e";

  function appWith(cookies, session) {
    var app = express();
    app.use(bodyParser.json());
    app.use(function (req, res, next) {
      req.cookies = cookies;
      req.session = session;
      next();
    });
    app.use(wishlist);
    app.use(helpers.errorHandler);
    return app;
  }

  var LOGGED_IN = {logged_in: "abc"};
  var SESSION = {customerId: "cust-1", id: "sess-1"};

  /* Catalogue knows Holy (with `stock` left) and nothing else; the basket holds `inCart` Holy;
   * the wishlist holds `saved` item ids. String URLs are the catalogue/basket (stock.js),
   * option objects are the wishlist. */
  function stubGets(stock, inCart, saved) {
    return sinon.stub(request, "get", function (options, cb) {
      var url = typeof options === "string" ? options : options.uri;
      if (url.indexOf(endpoints.catalogueUrl + "/catalogue/") === 0) {
        if (url.indexOf(HOLY) > -1) {
          return cb(null, {statusCode: 200}, JSON.stringify({id: HOLY, name: "Holy", price: 99.99, count: stock,
                                                             imageUrl: ["/img/holy.jpg"]}));
        }
        return cb(null, {statusCode: 404}, JSON.stringify({error: "not found"}));
      }
      if (url.indexOf(endpoints.wishlistsUrl) === 0) {
        return cb(null, {statusCode: 200}, (saved || []).map(function (id) { return {itemId: id}; }));
      }
      var items = inCart ? [{itemId: HOLY, quantity: inCart, unitPrice: 99.99}] : [];
      cb(null, {statusCode: 200}, JSON.stringify(items));
    });
  }

  describe("wishlist api", function() {
    var getStub, putStub, delStub, postStub;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      putStub = sinon.stub(request, "put", function (options, cb) { cb(null, {statusCode: 201}, {}); });
      delStub = sinon.stub(request, "del", function (options, cb) { cb(null, {statusCode: 202}, {}); });
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 201}, {}); });
    });

    afterEach(function() {
      if (getStub) { getStub.restore(); getStub = null; }
      putStub.restore();
      delStub.restore();
      postStub.restore();
    });

    describe("when logged out", function() {
      [["get", "/wishlist"], ["post", "/wishlist"], ["delete", "/wishlist/" + HOLY], ["post", "/wishlist/" + HOLY + "/move"]]
        .forEach(function (route) {
          it("refuses " + route[0].toUpperCase() + " " + route[1] + " with 401 without calling carts", function(done) {
            getStub = stubGets(5, 0, [HOLY]);
            chai.request(appWith({}, {id: "sess-1"}))[route[0]](route[1]).send({id: HOLY}).end(function (err, res) {
              expect(res).to.have.status(401);
              expect(getStub.called || putStub.called || delStub.called || postStub.called).to.equal(false);
              done();
            });
          });
        });
    });

    describe("GET /wishlist", function() {
      it("lists the session customer's socks from the catalogue, ignoring any customer in the query", function(done) {
        getStub = stubGets(5, 0, [HOLY]);
        chai.request(appWith(LOGGED_IN, SESSION)).get("/wishlist?custId=someone-else").end(function (err, res) {
          expect(res).to.have.status(200);
          expect(getStub.firstCall.args[0].uri).to.equal("http://carts/wishlists/cust-1");
          expect(res.body).to.deep.equal([{id: HOLY, name: "Holy", price: 99.99, imageUrl: ["/img/holy.jpg"],
                                           count: 5, available: true, reason: null}]);
          done();
        });
      });

      it("keeps sold-out and discontinued socks, marked unavailable", function(done) {
        getStub = stubGets(0, 0, [HOLY, GONE]);
        chai.request(appWith(LOGGED_IN, SESSION)).get("/wishlist").end(function (err, res) {
          expect(res).to.have.status(200);
          expect(res.body).to.have.length(2);
          expect(res.body[0]).to.include({id: HOLY, available: false, reason: "Out of stock"});
          expect(res.body[1]).to.include({id: GONE, available: false, reason: "No longer available"});
          done();
        });
      });

      it("answers 502 when carts can't be reached", function(done) {
        getStub = sinon.stub(request, "get", function (options, cb) { cb(new Error("ECONNREFUSED")); });
        chai.request(appWith(LOGGED_IN, SESSION)).get("/wishlist").end(function (err, res) {
          expect(res).to.have.status(502);
          done();
        });
      });
    });

    describe("POST /wishlist", function() {
      it("saves a catalogue sock for the session customer, ignoring any customer in the body", function(done) {
        getStub = stubGets(5, 0);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: HOLY, customerId: "someone-else"})
          .end(function (err, res) {
            expect(res).to.have.status(201);
            expect(putStub.firstCall.args[0].uri).to.equal("http://carts/wishlists/cust-1/items/" + HOLY);
            done();
          });
      });

      it("answers 200 when the sock was already saved", function(done) {
        getStub = stubGets(5, 0);
        putStub.restore();
        putStub = sinon.stub(request, "put", function (options, cb) { cb(null, {statusCode: 200}, {}); });
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: HOLY}).end(function (err, res) {
          expect(res).to.have.status(200);
          done();
        });
      });

      it("saves a sold-out sock too (it can be moved once it is back)", function(done) {
        getStub = stubGets(0, 0);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: HOLY}).end(function (err, res) {
          expect(res).to.have.status(201);
          done();
        });
      });

      it("refuses a sock the catalogue doesn't have", function(done) {
        getStub = stubGets(5, 0);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: GONE}).end(function (err, res) {
          expect(res).to.have.status(404);
          expect(res.body.message).to.equal("This sock is no longer available.");
          expect(putStub.called).to.equal(false);
          done();
        });
      });

      [undefined, "", "../carts/cust-2", {"$gt": ""}, 42].forEach(function (bad) {
        it("refuses id " + JSON.stringify(bad) + " without calling anything", function(done) {
          getStub = stubGets(5, 0);
          chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: bad}).end(function (err, res) {
            expect(res).to.have.status(400);
            expect(getStub.called || putStub.called).to.equal(false);
            done();
          });
        });
      });

      it("refuses a non-JSON request (what a cross-site form can send) with 415", function(done) {
        getStub = stubGets(5, 0);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").type("form").send({id: HOLY}).end(function (err, res) {
          expect(res).to.have.status(415);
          expect(putStub.called).to.equal(false);
          done();
        });
      });
    });

    describe("DELETE /wishlist/:id", function() {
      it("removes the sock from the session customer's wishlist", function(done) {
        chai.request(appWith(LOGGED_IN, SESSION)).delete("/wishlist/" + HOLY).end(function (err, res) {
          expect(res).to.have.status(202);
          expect(delStub.firstCall.args[0].uri).to.equal("http://carts/wishlists/cust-1/items/" + HOLY);
          done();
        });
      });

      it("refuses a malformed id without calling carts", function(done) {
        chai.request(appWith(LOGGED_IN, SESSION)).delete("/wishlist/..%2f..%2fcarts").end(function (err, res) {
          expect(res).to.have.status(404);
          expect(delStub.called).to.equal(false);
          done();
        });
      });
    });

    describe("POST /wishlist/:id/move", function() {
      it("puts the sock in the basket, then takes it off the wishlist", function(done) {
        getStub = stubGets(5, 0, [HOLY]);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").send({}).end(function (err, res) {
          expect(res).to.have.status(201);
          expect(res.body).to.deep.equal({id: HOLY, movedToCart: true, removedFromWishlist: true});
          expect(postStub.firstCall.args[0].uri).to.equal("http://carts/carts/cust-1/items");
          expect(postStub.firstCall.args[0].body).to.deep.equal({itemId: HOLY, unitPrice: 99.99});
          expect(delStub.firstCall.args[0].uri).to.equal("http://carts/wishlists/cust-1/items/" + HOLY);
          expect(postStub.calledBefore(delStub)).to.equal(true);
          done();
        });
      });

      it("refuses a sold-out sock and leaves it on the wishlist", function(done) {
        getStub = stubGets(0, 0, [HOLY]);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").send({}).end(function (err, res) {
          expect(res).to.have.status(409);
          expect(res.body.message).to.equal("Holy is out of stock.");
          expect(postStub.called).to.equal(false);
          expect(delStub.called).to.equal(false);
          done();
        });
      });

      it("refuses when the basket already holds all the stock, and leaves it on the wishlist", function(done) {
        getStub = stubGets(1, 1, [HOLY]);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").send({}).end(function (err, res) {
          expect(res).to.have.status(409);
          expect(res.body.message).to.equal("Only 1 of Holy left.");
          expect(delStub.called).to.equal(false);
          done();
        });
      });

      it("refuses a discontinued sock and leaves it on the wishlist", function(done) {
        getStub = stubGets(5, 0, [GONE]);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + GONE + "/move").send({}).end(function (err, res) {
          expect(res).to.have.status(404);
          expect(postStub.called).to.equal(false);
          expect(delStub.called).to.equal(false);
          done();
        });
      });

      it("still reports success when the sock is in the basket but couldn't be taken off the wishlist", function(done) {
        getStub = stubGets(5, 0, [HOLY]);
        delStub.restore();
        delStub = sinon.stub(request, "del", function (options, cb) { cb(new Error("ECONNREFUSED")); });
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").send({}).end(function (err, res) {
          expect(res).to.have.status(201);
          expect(res.body).to.deep.equal({id: HOLY, movedToCart: true, removedFromWishlist: false});
          done();
        });
      });

      it("refuses a non-JSON request (what a cross-site form can send) with 415", function(done) {
        getStub = stubGets(5, 0, [HOLY]);
        chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").type("form").send({x: 1})
          .end(function (err, res) {
            expect(res).to.have.status(415);
            expect(postStub.called || delStub.called).to.equal(false);
            done();
          });
      });
    });
  });

  describe("wishlist api when another service fails", function() {
    var getStub, putStub, delStub, postStub;
    var SOCK_2 = "808a2de1-1aaa-4c25-a9b9-6612e8f29a38";

    before(function() {
      chai.use(chaiHttp);
    });

    /* carts answers the wishlist GET with `wishlistStatus`/`saved`; the catalogue answers every lookup
     * with `catalogueStatus` (Holy and SOCK_2 when 200). */
    function stub(catalogueStatus, wishlistStatus, saved) {
      getStub = sinon.stub(request, "get", function (options, cb) {
        var url = typeof options === "string" ? options : options.uri;
        if (url.indexOf(endpoints.catalogueUrl + "/catalogue/") === 0) {
          var id = url.indexOf(HOLY) > -1 ? HOLY : SOCK_2;
          return cb(null, {statusCode: catalogueStatus},
                    catalogueStatus === 200 ? JSON.stringify({id: id, name: id, price: 1, count: 5}) : "<html>down</html>");
        }
        if (url.indexOf(endpoints.wishlistsUrl) === 0) {
          return cb(null, {statusCode: wishlistStatus}, (saved || []).map(function (i) { return {itemId: i}; }));
        }
        cb(null, {statusCode: 200}, "[]");
      });
    }

    beforeEach(function() {
      putStub = sinon.stub(request, "put", function (options, cb) { cb(null, {statusCode: 201}, {}); });
      delStub = sinon.stub(request, "del", function (options, cb) { cb(null, {statusCode: 202}, {}); });
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 201}, {}); });
    });

    afterEach(function() {
      if (getStub) { getStub.restore(); getStub = null; }
      putStub.restore();
      delStub.restore();
      postStub.restore();
    });

    it("GET keeps carts' order (newest first) across several socks", function(done) {
      stub(200, 200, [SOCK_2, HOLY]);
      chai.request(appWith(LOGGED_IN, SESSION)).get("/wishlist").end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body.map(function (i) { return i.id; })).to.deep.equal([SOCK_2, HOLY]);
        done();
      });
    });

    /* What the real catalogue answers for an unknown sock (seen live 2026-12-22): 500 with
     * {"error":"Do: not found",...}, not a 404. */
    function stubCatalogueNotFoundAs500(saved) {
      getStub = sinon.stub(request, "get", function (options, cb) {
        var url = typeof options === "string" ? options : options.uri;
        if (url.indexOf(endpoints.catalogueUrl + "/catalogue/") === 0) {
          return cb(null, {statusCode: 500},
                    JSON.stringify({error: "Do: not found", status_code: 500, status_text: "Internal Server Error"}));
        }
        if (url.indexOf(endpoints.wishlistsUrl) === 0) {
          return cb(null, {statusCode: 200}, (saved || []).map(function (i) { return {itemId: i}; }));
        }
        cb(null, {statusCode: 200}, "[]");
      });
    }

    it("GET lists a sock the catalogue answers 500 'not found' for as no longer available", function(done) {
      stubCatalogueNotFoundAs500([HOLY]);
      chai.request(appWith(LOGGED_IN, SESSION)).get("/wishlist").end(function (err, res) {
        expect(res).to.have.status(200);
        expect(res.body[0]).to.include({id: HOLY, available: false, reason: "No longer available"});
        done();
      });
    });

    it("POST refuses (404) a sock the catalogue answers 500 'not found' for", function(done) {
      stubCatalogueNotFoundAs500([]);
      chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: HOLY}).end(function (err, res) {
        expect(res).to.have.status(404);
        expect(res.body.message).to.equal("This sock is no longer available.");
        expect(putStub.called).to.equal(false);
        done();
      });
    });

    it("move refuses (404) a sock the catalogue answers 500 'not found' for, and keeps it on the wishlist", function(done) {
      stubCatalogueNotFoundAs500([HOLY]);
      chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").send({}).end(function (err, res) {
        expect(res).to.have.status(404);
        expect(postStub.called).to.equal(false);
        expect(delStub.called).to.equal(false);
        done();
      });
    });

    it("GET answers 502 when carts answers with an error", function(done) {
      stub(200, 500, []);
      chai.request(appWith(LOGGED_IN, SESSION)).get("/wishlist").end(function (err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("GET answers 502 when the catalogue is down, instead of marking every sock as gone", function(done) {
      stub(503, 200, [HOLY]);
      chai.request(appWith(LOGGED_IN, SESSION)).get("/wishlist").end(function (err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("POST answers 502 (not 'no longer available') when the catalogue is down", function(done) {
      stub(503, 200, []);
      chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: HOLY}).end(function (err, res) {
        expect(res).to.have.status(502);
        expect(putStub.called).to.equal(false);
        done();
      });
    });

    it("POST answers 502 when carts can't save it", function(done) {
      stub(200, 200, []);
      putStub.restore();
      putStub = sinon.stub(request, "put", function (options, cb) { cb(null, {statusCode: 500}, {}); });
      chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: HOLY}).end(function (err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("POST answers 502 with no error details when the catalogue can't be reached", function(done) {
      getStub = sinon.stub(request, "get", function (options, cb) { cb(new Error("ECONNREFUSED")); });
      chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist").send({id: HOLY}).end(function (err, res) {
        expect(res).to.have.status(502);
        expect(JSON.stringify(res.body)).to.not.contain("ECONNREFUSED");
        done();
      });
    });

    it("DELETE answers 502 when carts answers with an error", function(done) {
      delStub.restore();
      delStub = sinon.stub(request, "del", function (options, cb) { cb(null, {statusCode: 500}, {}); });
      chai.request(appWith(LOGGED_IN, SESSION)).delete("/wishlist/" + HOLY).end(function (err, res) {
        expect(res).to.have.status(502);
        done();
      });
    });

    it("move answers 502 and keeps the sock on the wishlist when the basket can't take it", function(done) {
      stub(200, 200, [HOLY]);
      postStub.restore();
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 500}, {}); });
      chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").send({}).end(function (err, res) {
        expect(res).to.have.status(502);
        expect(delStub.called).to.equal(false);
        done();
      });
    });

    it("move answers 502 and keeps the sock on the wishlist when the catalogue is down", function(done) {
      stub(503, 200, [HOLY]);
      chai.request(appWith(LOGGED_IN, SESSION)).post("/wishlist/" + HOLY + "/move").send({}).end(function (err, res) {
        expect(res).to.have.status(502);
        expect(postStub.called).to.equal(false);
        expect(delStub.called).to.equal(false);
        done();
      });
    });
  });

  describe("wishlistsUrl", function() {
    it("points to the carts service", function() {
      expect(endpoints.wishlistsUrl).to.equal("http://carts/wishlists");
    });
  });
}());
