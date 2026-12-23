(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , cart       = require("../../api/cart")
    , orders     = require("../../api/orders")

  var HOLY = "03fef6ac-1896-4ce8-bd69-b798f85c6e0b";

  function appWith(router, cookies, session) {
    var app = express();
    app.use(bodyParser.json());
    app.use(function (req, res, next) {
      req.cookies = cookies;
      req.session = session;
      next();
    });
    app.use(router);
    return app;
  }

  var LOGGED_IN = {logged_in: "abc"};
  var SESSION = {customerId: "cust-1", id: "sess-1"};

  /* Catalogue says Holy has `stock` left; the cart already holds `inCart` of it. */
  function stubGets(stock, inCart) {
    return sinon.stub(request, "get", function (url, cb) {
      if (url.indexOf("/catalogue/") > -1) {
        return cb(null, {statusCode: 200}, JSON.stringify({id: HOLY, name: "Holy", price: 99.99, count: stock}));
      }
      var items = inCart ? [{itemId: HOLY, quantity: inCart, unitPrice: 99.99}] : [];
      cb(null, {statusCode: 200}, JSON.stringify(items));
    });
  }

  describe("cart stock checks", function() {
    var getStub, postStub, patchStub;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: 201}, {}); });
      patchStub = sinon.stub(request, "patch", function (options, cb) { cb(null, {statusCode: 202}, {}); });
    });

    afterEach(function() {
      if (getStub) { getStub.restore(); }
      postStub.restore();
      patchStub.restore();
    });

    it("adds when there is stock left", function(done) {
      getStub = stubGets(1, 0);
      chai.request(appWith(cart, LOGGED_IN, SESSION)).post("/cart").send({id: HOLY}).end(function (err, res) {
        expect(res).to.have.status(201);
        expect(postStub.calledOnce).to.equal(true);
        done();
      });
    });

    it("refuses to add a sold-out sock", function(done) {
      getStub = stubGets(0, 0);
      chai.request(appWith(cart, LOGGED_IN, SESSION)).post("/cart").send({id: HOLY}).end(function (err, res) {
        expect(res).to.have.status(409);
        expect(res.body.message).to.equal("Holy is out of stock.");
        expect(postStub.called).to.equal(false);
        done();
      });
    });

    it("refuses to add more than the stock, counting what's already in the basket", function(done) {
      getStub = stubGets(1, 1);
      chai.request(appWith(cart, LOGGED_IN, SESSION)).post("/cart").send({id: HOLY}).end(function (err, res) {
        expect(res).to.have.status(409);
        expect(res.body.message).to.equal("Only 1 of Holy left.");
        expect(postStub.called).to.equal(false);
        done();
      });
    });

    it("refuses an unknown sock", function(done) {
      getStub = sinon.stub(request, "get", function (url, cb) {
        cb(null, {statusCode: 404}, JSON.stringify({error: "not found", status_code: 404}));
      });
      chai.request(appWith(cart, LOGGED_IN, SESSION)).post("/cart").send({id: "nope"}).end(function (err, res) {
        expect(res).to.have.status(404);
        expect(postStub.called).to.equal(false);
        done();
      });
    });

    it("refuses an update above the stock", function(done) {
      getStub = stubGets(1, 1);
      chai.request(appWith(cart, LOGGED_IN, SESSION)).post("/cart/update").send({id: HOLY, quantity: 2}).end(function (err, res) {
        expect(res).to.have.status(409);
        expect(res.body.message).to.equal("Only 1 of Holy left.");
        expect(patchStub.called).to.equal(false);
        done();
      });
    });

    it("allows an update within the stock", function(done) {
      getStub = stubGets(5, 1);
      chai.request(appWith(cart, LOGGED_IN, SESSION)).post("/cart/update").send({id: HOLY, quantity: 5}).end(function (err, res) {
        expect(res).to.have.status(202);
        expect(patchStub.firstCall.args[0].body).to.deep.equal({itemId: HOLY, quantity: 5, unitPrice: 99.99});
        done();
      });
    });
  });

  describe("POST /orders/:id/cancel", function() {
    var postStub;
    var ORDER = "6b28f29aca03a80007bbd1fb";

    afterEach(function() {
      if (postStub) { postStub.restore(); postStub = null; }
    });

    function ordersReplies(status, body) {
      postStub = sinon.stub(request, "post", function (options, cb) { cb(null, {statusCode: status}, body); });
    }

    it("refuses when logged out", function(done) {
      ordersReplies(200, {});
      chai.request(appWith(orders, {}, {})).post("/orders/" + ORDER + "/cancel").end(function (err, res) {
        expect(res).to.have.status(401);
        expect(postStub.called).to.equal(false);
        done();
      });
    });

    it("refuses malformed order ids without calling orders", function(done) {
      ordersReplies(200, {});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/..%2fcoupons/cancel").send({}).end(function (err, res) {
        expect(res.status).to.be.within(400, 404);
        expect(postStub.called).to.equal(false);
        done();
      });
    });

    it("cancels for the session customer only", function(done) {
      ordersReplies(200, {id: ORDER, status: "CANCELLED", stockRestored: true});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/cancel").send({customerId: "someone-else"})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(res.body.status).to.equal("CANCELLED");
          var options = postStub.firstCall.args[0];
          expect(options.uri).to.equal("http://orders/orders/" + ORDER + "/cancel");
          expect(options.body).to.deep.equal({customerId: "cust-1"});
          done();
        });
    });

    it("passes the refund outcome back to the shopper", function(done) {
      ordersReplies(200, {id: ORDER, status: "CANCELLED", stockRestored: true, refundStatus: "REFUNDED",
                          refundAmount: 18, refundedAt: "2026-12-22T10:00:00.000+0000"});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/cancel").send({})
        .end(function (err, res) {
          expect(res).to.have.status(200);
          expect(res.body.refundStatus).to.equal("REFUNDED");
          expect(res.body.refundAmount).to.equal(18);
          done();
        });
    });

    it("passes on why an order can't be cancelled", function(done) {
      ordersReplies(409, {message: "This order has already shipped and can't be cancelled.", exception: "x.Y"});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/cancel").send({}).end(function (err, res) {
        expect(res).to.have.status(409);
        expect(res.body).to.deep.equal({message: "This order has already shipped and can't be cancelled."});
        done();
      });
    });

    it("hides whether someone else's order exists", function(done) {
      ordersReplies(404, {message: "Order not found.", path: "/orders/x/cancel"});
      chai.request(appWith(orders, LOGGED_IN, SESSION)).post("/orders/" + ORDER + "/cancel").send({}).end(function (err, res) {
        expect(res).to.have.status(404);
        expect(res.body).to.deep.equal({message: "Order not found."});
        done();
      });
    });
  });
}());
