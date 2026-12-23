(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , bodyParser = require("body-parser")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , orders     = require("../../api/orders")

  describe("POST /orders coupon forwarding", function() {
    var getStub, postStub, app;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      // customer, then address and card lookups on the user service
      getStub = sinon.stub(request, "get", function (url, callback) {
        if (url === "http://user/customers/cust-1") {
          return callback(null, {statusCode: 200}, JSON.stringify({_links: {
            customer:  {href: "http://user/customers/cust-1"},
            addresses: {href: "http://user/customers/cust-1/addresses"},
            cards:     {href: "http://user/customers/cust-1/cards"}
          }}));
        }
        if (url === "http://user/customers/cust-1/addresses") {
          return callback(null, {statusCode: 200}, JSON.stringify({_embedded: {address: [
            {_links: {self: {href: "http://user/addresses/a1"}}}]}}));
        }
        return callback(null, {statusCode: 200}, JSON.stringify({_embedded: {card: [
          {_links: {self: {href: "http://user/cards/c1"}}}]}}));
      });
      postStub = sinon.stub(request, "post", function (options, callback) {
        callback(null, {statusCode: 201}, {id: "order-1"});
      });

      app = express();
      app.use(bodyParser.json());
      app.use(function (req, res, next) {
        req.cookies = {logged_in: "abc"};
        req.session = {customerId: "cust-1"};
        next();
      });
      app.use(orders);
    });

    afterEach(function() {
      getStub.restore();
      postStub.restore();
    });

    function placeOrder(body, check) {
      chai.request(app).post("/orders").send(body).end(function (err, res) {
        expect(res).to.have.status(201);
        check(postStub.firstCall.args[0]);
      });
    }

    it("forwards a trimmed coupon to the orders service", function(done) {
      placeOrder({coupon: "  save10 "}, function (options) {
        expect(options.uri).to.equal("http://orders/orders");
        expect(options.body.coupon).to.equal("save10");
        expect(options.body.items).to.equal("http://carts/carts/cust-1/items");
        done();
      });
    });

    it("leaves the coupon out when none is given", function(done) {
      placeOrder({}, function (options) {
        expect(options.body).to.not.have.property("coupon");
        done();
      });
    });

    it("leaves the coupon out when it is blank or not a string", function(done) {
      placeOrder({coupon: {"$ne": null}}, function (options) {
        expect(options.body).to.not.have.property("coupon");
        placeOrder({coupon: "   "}, function (options2) {
          expect(postStub.secondCall.args[0].body).to.not.have.property("coupon");
          done();
        });
      });
    });
  });
}());
