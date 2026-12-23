(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , coupons    = require("../../api/coupons")

  /* Builds an app with the session/cookies the real server would provide. */
  function appWith(cookies, session) {
    var app = express();
    app.use(bodyParser.json());
    app.use(function (req, res, next) {
      req.cookies = cookies;
      req.session = session;
      next();
    });
    app.use(coupons);
    return app;
  }

  describe("coupons api", function() {
    var postStub;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      postStub = sinon.stub(request, "post");
    });

    afterEach(function() {
      postStub.restore();
    });

    describe("POST /coupons/quote", function() {
      it("refuses customers who are not logged in", function(done) {
        chai.request(appWith({}, {})).
          post("/coupons/quote").
          send({code: "SAVE10"}).
          end(function(err, res) {
            expect(res).to.have.status(401);
            expect(postStub.called).to.equal(false);
            done();
          });
      });

      it("rejects a missing code without calling orders", function(done) {
        chai.request(appWith({logged_in: "abc"}, {customerId: "cust-1"})).
          post("/coupons/quote").
          send({code: "   "}).
          end(function(err, res) {
            expect(res).to.have.status(400);
            expect(postStub.called).to.equal(false);
            done();
          });
      });

      it("forwards the code with the session customer's cart items, ignoring any client-supplied items", function(done) {
        var quote = {code: "SAVE10", type: "PERCENTAGE", value: 10, subtotal: 20, discount: 2, shipping: 4.99, total: 22.99};
        postStub.yields(null, {statusCode: 200}, quote);

        chai.request(appWith({logged_in: "abc"}, {customerId: "cust-1"})).
          post("/coupons/quote").
          send({code: " save10 ", items: "http://evil/items"}).
          end(function(err, res) {
            expect(res).to.have.status(200);
            expect(res.body).to.deep.equal(quote);
            var options = postStub.firstCall.args[0];
            expect(options.uri).to.equal("http://orders/coupons/quote");
            expect(options.body).to.deep.equal({code: "save10", customerId: "cust-1", items: "http://carts/carts/cust-1/items",
                                                currency: "USD"});
            done();
          });
      });

      it("passes the orders service's rejection message through", function(done) {
        postStub.yields(null, {statusCode: 406}, {message: "Coupon FIVEOFF requires a minimum order of $25.00.", exception: "x.y.Z"});

        chai.request(appWith({logged_in: "abc"}, {customerId: "cust-1"})).
          post("/coupons/quote").
          send({code: "FIVEOFF"}).
          end(function(err, res) {
            expect(res).to.have.status(406);
            expect(res.body).to.deep.equal({message: "Coupon FIVEOFF requires a minimum order of $25.00."});
            done();
          });
      });

      it("hides unexpected orders failures behind a generic message", function(done) {
        postStub.yields(null, {statusCode: 500}, {message: "NullPointerException", trace: "..."});

        chai.request(appWith({logged_in: "abc"}, {customerId: "cust-1"})).
          post("/coupons/quote").
          send({code: "SAVE10"}).
          end(function(err, res) {
            expect(res).to.have.status(502);
            expect(res.body.message).to.not.contain("NullPointer");
            done();
          });
      });
    });
  });
}());
