(function (){
  'use strict';

  var express    = require("express")
    , request    = require("request")
    , chai       = require("chai")
    , chaiHttp   = require("chai-http")
    , sinon      = require("sinon")
    , expect     = chai.expect
    , orders     = require("../../api/orders")

  describe("orders GET pass-through", function() {
    var getStub, app;

    before(function() {
      chai.use(chaiHttp);
    });

    beforeEach(function() {
      getStub = sinon.stub(request, "get", function () {
        return {pipe: function (res) { res.status(200).json({id: "ok"}); }};
      });
      app = express();
      app.use(orders);
    });

    afterEach(function() {
      getStub.restore();
    });

    it("proxies a single order by id, without the query string", function(done) {
      chai.request(app).
        get("/orders/57a98d98e4b00679b4a830af?x=1").
        end(function(err, res) {
          expect(res).to.have.status(200);
          expect(getStub.firstCall.args[0]).to.equal("http://orders/orders/57a98d98e4b00679b4a830af");
          done();
        });
    });

    ["/orders/%2e%2e/coupons",
     "/orders/%2E%2E/coupons/search/code?code=SAVE10",
     "/orders/..%2fcoupons",
     "/orders/search/customerId?custId=someone-else",
     "/orders/abc/def"].forEach(function (path) {
      it("refuses " + path, function(done) {
        chai.request(app).
          get(path).
          end(function(err, res) {
            expect(res).to.have.status(404);
            expect(getStub.called).to.equal(false);
            done();
          });
      });
    });
  });
}());
