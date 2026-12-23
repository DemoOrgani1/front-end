function login() {
    var username = $('#username-modal').val();
    var password = $('#password-modal').val();
    $.ajax({
        url: "login",
        type: "GET",
        async: false,
        success: function (data, textStatus, jqXHR) {
            $("#login-message").html('<div class="alert alert-success">Login successful.</div>');
            console.log('posted: ' + textStatus);
            console.log("logged_in cookie: " + $.cookie('logged_in'));
            setTimeout(function(){
                location.reload();
            }, 1500);
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#login-message").html('<div class="alert alert-danger">Invalid login credentials.</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
        beforeSend: function (xhr) {
            xhr.setRequestHeader("Authorization", "Basic " + btoa(username + ":" + password));
        }
    });
    return false;
}

function register() {
    var username = $('#register-username-modal').val();
    var email = $('#register-email-modal').val();
    var password = $('#register-password-modal').val();
    var firstName = $('#register-first-modal').val();
    var lastName = $('#register-last-modal').val();
    var postvals = JSON.stringify({
		"username": username,
		"password": password,
		"email": email,
		"firstName": firstName,
		"lastName": lastName
	});
	console.log(postvals);
    $.ajax({
        url: "register",
        type: "POST",
        async: false,
	data: postvals,
        success: function (data, textStatus, jqXHR) {
            $("#registration-message").html('<div class="alert alert-success">Registration and login successful.</div>');
            console.log('posted: ' + textStatus);
            console.log("logged_in cookie: " + $.cookie('logged_in'));
            setTimeout(function(){
                location.reload();
            }, 1500);
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#registration-message").html('<div class="alert alert-danger">There was a problem with your registration: ' + errorThrown + '</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
    });
    return false;
}

function logout() {
    $.removeCookie('logged_in');
    location.reload();
}

function setNewPageSize(value) {
    location.search = $.query.set("page", 1).set("size", value);
}

function setNewPage(value) {
    location.search = $.query.set("page", value);
}

function setNewTags(value) {
    location.search = $.query.set("tags", value);
}

function resetTags() {
    location.search = $.query.remove("tags");
}

/* ---- Premium membership ----
 * Members get 10% off and free shipping; the orders service does the real pricing. These helpers only
 * display status and member prices. ES5 only (the e2e tests run in PhantomJS). */
var PREMIUM_SHIPPING = 4.99;
var membershipCache;          // undefined = not loaded yet; null = logged out or unavailable
var membershipWaiting = null; // callbacks waiting for the in-flight request

/* Calls back with the logged-in customer's membership status, or null when logged out / unavailable.
 * One request per page, shared by every caller. */
function loadMembership(callback) {
    if (!$.cookie('logged_in')) {
        return callback(null);
    }
    if (membershipCache !== undefined) {
        return callback(membershipCache);
    }
    if (membershipWaiting) {
        membershipWaiting.push(callback);
        return;
    }
    membershipWaiting = [callback];
    $.ajax({
        url: "/membership",
        type: "GET",
        dataType: "json",
        success: function (data) {
            finishMembership(data);
        },
        error: function () {
            finishMembership(null);
        }
    });
}

function finishMembership(status) {
    membershipCache = status;
    var waiting = membershipWaiting || [];
    membershipWaiting = null;
    for (var i = 0; i < waiting.length; i++) {
        waiting[i](status);
    }
}

/* Joins (join = true) or cancels Premium for the logged-in customer; calls back (error, status). */
function setMembership(join, callback) {
    $.ajax({
        url: "/membership",
        type: join ? "POST" : "DELETE",
        dataType: "json",
        success: function (status) {
            membershipCache = status;
            callback(null, status);
        },
        error: function (jqXHR) {
            callback((jqXHR.responseJSON && jqXHR.responseJSON.message) || "Could not update Premium membership.");
        }
    });
}

/* ---- Currencies ----
 * Prices are stored in USD. The shopper picks USD, EUR, GBP or INR (header menu); orders prices, charges and
 * records orders in it. For display the browser converts a USD price exactly as orders does: each unit price is
 * round(usd x rate, 2), half up, with the rates orders publishes (GET /currencies). Amounts that orders already
 * worked out (basket totals, orders) are shown as they are, in their own currency. */
var CURRENCY_FALLBACK = {"default": "USD", currencies: [{code: "USD", symbol: "$", rate: "1"}]};
var currencyTable = null;

function currencies() {
    if (currencyTable) {
        return currencyTable;
    }
    try {
        var stored = window.sessionStorage.getItem('currencies');
        if (stored) {
            currencyTable = JSON.parse(stored);
            return currencyTable;
        }
    } catch (e) {
        // no storage: fetch below
    }
    // Prices can't be shown without the rates, so this one small request is made synchronously, once per tab.
    $.ajax({
        url: "/currencies",
        type: "GET",
        dataType: "json",
        async: false,
        success: function (data) {
            if (data && data.currencies) {
                currencyTable = data;
                try {
                    window.sessionStorage.setItem('currencies', JSON.stringify(data));
                } catch (e) {
                    // fine: kept in memory for this page
                }
            }
        }
    });
    return currencyTable || CURRENCY_FALLBACK;
}

function currencyInfo(code) {
    var list = currencies().currencies;
    for (var i = 0; i < list.length; i++) {
        if (list[i].code === code) {
            return list[i];
        }
    }
    return null;
}

/* The shopper's currency (remembered in the "currency" cookie by the server), when it is one we have rates for. */
function currentCurrency() {
    var code = ($.cookie('currency') || 'USD').toUpperCase();
    return currencyInfo(code) ? code : 'USD';
}

/* A USD price in the currency: round(usd x rate, 2) half up, in whole numbers so it matches the server exactly
 * (rates have at most 6 decimals). */
function convertPrice(usd, code) {
    var info = currencyInfo(code || currentCurrency());
    if (!info) {
        return usd;
    }
    var cents = Math.round(usd * 100);
    var rateMicros = Math.round(parseFloat(info.rate) * 1000000);
    return Math.floor((cents * rateMicros + 500000) / 1000000) / 100;
}

/* "€16.56". amount is already in the currency (default: the shopper's). */
function formatMoney(amount, code) {
    var info = currencyInfo(code || currentCurrency()) || {symbol: (code || 'USD') + ' '};
    var value = Number(amount) || 0;
    return (value < 0 ? '-' : '') + info.symbol + Math.abs(value).toFixed(2);
}

/* A USD catalogue price, shown in the shopper's currency. */
function formatUsd(usd) {
    var code = currentCurrency();
    return formatMoney(convertPrice(usd, code), code);
}

/* The currency menu in the header: choosing one remembers it (visit, browser and account) and reloads. */
function renderCurrencyMenu(container) {
    var select = $('<select id="currencySelect" class="input-sm" aria-label="Currency">');
    var current = currentCurrency();
    $.each(currencies().currencies, function (i, info) {
        var option = $('<option>').val(info.code).text(info.symbol + ' ' + info.code);
        if (info.code === current) {
            option.attr('selected', 'selected');
        }
        select.append(option);
    });
    select.on('change', function () {
        $.ajax({
            url: "/currency",
            type: "POST",
            contentType: "application/json; charset=utf-8",
            dataType: "json",
            data: JSON.stringify({currency: select.val()}),
            complete: function () {
                location.reload();
            }
        });
    });
    $(container).empty().append(select);
}

/* Price after the 10% member discount, rounded to cents like the orders service (half up). Works in whole
 * cents so prices like 1.15 round the same way as the server (discount 0.12, price 1.03). */
function memberPrice(price) {
    var cents = Math.round(price * 100);
    var discountCents = Math.floor(cents / 10 + 0.5);
    return (cents - discountCents) / 100;
}

/* Fills every .premium-price[data-price] under root: members see their price, logged-in non-members
 * see what members pay. Nothing is shown when logged out. */
function showMemberPrices(root) {
    loadMembership(function (status) {
        if (!status) {
            return;
        }
        $(root || document).find('.premium-price').each(function () {
            var price = parseFloat($(this).attr('data-price'));
            if (isNaN(price)) {
                return;
            }
            var text = formatMoney(memberPrice(convertPrice(price)), currentCurrency());
            if (status.premium) {
                $(this).empty().append($('<strong class="text-success">').text('Premium price ' + text));
            } else {
                $(this).empty().append($('<small class="text-muted">').text('Premium members pay ' + text));
            }
        });
    });
}

/* The coupon applied in the basket, kept for this browser tab until the order is placed. */
function getAppliedCoupon() {
    try {
        return window.sessionStorage.getItem('coupon');
    } catch (e) {
        return null;
    }
}

function setAppliedCoupon(code) {
    try {
        if (code) {
            window.sessionStorage.setItem('coupon', code);
        } else {
            window.sessionStorage.removeItem('coupon');
        }
    } catch (e) {
        // sessionStorage unavailable (e.g. private mode); the coupon just won't persist across reloads.
    }
}

/* Loyalty points to spend on the order, as last priced in the basket (0 = don't use points). Kept for this tab. */
function getPointsToUse() {
    try {
        var points = parseInt(window.sessionStorage.getItem('points'), 10);
        return points > 0 ? points : 0;
    } catch (e) {
        return 0;
    }
}

function setPointsToUse(points) {
    try {
        if (points > 0) {
            window.sessionStorage.setItem('points', String(points));
        } else {
            window.sessionStorage.removeItem('points');
        }
    } catch (e) {
        // sessionStorage unavailable; the choice just won't persist across reloads.
    }
}

/* The body sent to price the basket or place the order: the applied coupon and points, if any. */
function checkoutBody(coupon, points) {
    var body = {};
    if (coupon) {
        body.coupon = coupon;
    }
    if (points > 0) {
        body.points = points;
    }
    return body;
}

/* What happened to an order's loyalty points, in words, or "" when it had none. */
function loyaltyNote(order) {
    var earned = order.pointsEarned || 0;
    var spent = order.pointsRedeemed || 0;
    var parts = [];
    if (order.status === 'CANCELLED') {
        if (earned > 0) {
            parts.push(earned + ' points earned were taken back');
        }
        if (spent > 0) {
            parts.push(spent + ' points spent were returned to you');
        }
        return parts.length ? 'Cancelled: ' + parts.join('; ') + '.' : '';
    }
    if (earned > 0) {
        parts.push('You earned ' + earned + ' loyalty points');
    }
    if (spent > 0) {
        parts.push((parts.length ? 'and used ' : 'You used ') + spent);
    }
    return parts.length ? parts.join(' ') + ' on this order.' : '';
}

function order() {
    if (!$.cookie('logged_in')) {
        $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> You must be logged in to place an order.</div>');
        return false;
    }

    var success = false;
    var coupon = getAppliedCoupon();
    $.ajax({
        url: "orders",
        type: "POST",
        async: false,
        contentType: "application/json; charset=utf-8",
        data: JSON.stringify(checkoutBody(coupon, getPointsToUse())),
        success: function (data, textStatus, jqXHR) {
            if (jqXHR.status == 201) {
                console.log("Order placed.");
                $("#user-message").html('<div class="alert alert-success alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Order placed.</div>');
                setAppliedCoupon(null);
                setPointsToUse(0);
                deleteCart();
                success = true;
            }
        },
        error: function (jqXHR, textStatus, errorThrown) {
            var response_payload = {};
            try {
                response_payload = JSON.parse(jqXHR.responseText) || {};
            } catch (e) {
                response_payload = {};
            }
            console.log('error: ' + jqXHR.responseText);
            // 406: refused (coupon, basket, out of stock); 503: stock couldn't be checked. Others: generic.
            var message = (jqXHR.status == 406 || jqXHR.status == 503) && response_payload.message
                ? response_payload.message : "Something went wrong. Please try again.";
            // The message can contain shopper input (e.g. a coupon code), so insert it as text, never as HTML.
            $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Error placing order. <span class="order-error-message"></span></div>');
            $("#user-message .order-error-message").text(message);
        }
    });
    return success;
}

/* "Buy now": orders `quantity` of one sock straight away, leaving the basket as it is. The coupon and points
 * applied in the basket are used and, once spent on this order, cleared. Guests are shown the login box. */
function buyNow(id, quantity) {
    if (!$.cookie('logged_in')) {
        showUserMessage("Log in to buy this sock.");
        $('#login-modal').modal('show');
        return false;
    }
    var amount = parseInt(quantity, 10);
    if (isNaN(amount) || amount < 1 || String(amount) !== String(quantity).replace(/^\s+|\s+$/g, '')) {
        showUserMessage("Quantity must be a whole number of at least 1.");
        return false;
    }
    var body = checkoutBody(getAppliedCoupon(), getPointsToUse());
    body.id = id;
    body.quantity = amount;
    var button = $('.buy-now').addClass('disabled').attr('aria-disabled', 'true');
    $.ajax({
        url: "orders/buy-now",
        type: "POST",
        contentType: "application/json; charset=utf-8",
        dataType: "json",
        data: JSON.stringify(body),
        success: function (data, textStatus, jqXHR) {
            setAppliedCoupon(null);
            setPointsToUse(0);
            var alert = $('<div class="alert alert-success alert-dismissible" role="alert">' +
                '<button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button>' +
                ' Order placed. Your basket has not changed. <a href="customer-orders.html">See your orders</a></div>');
            $('#user-message').empty().append(alert);
        },
        error: function (jqXHR) {
            if (jqXHR.status === 401) {
                $('#login-modal').modal('show');
            }
            // 400/406/503 carry a reason for the shopper (stock, coupon, points); insert it as text, never HTML.
            var known = jqXHR.status === 400 || jqXHR.status === 401 || jqXHR.status === 406 || jqXHR.status === 503;
            showUserMessage("Error placing order. " +
                (known ? messageFrom(jqXHR, "Please try again.") : "Something went wrong. Please try again."));
        },
        complete: function () {
            // A sold-out sock's button was disabled by showStock and stays so.
            if (button.attr('title') !== 'Out of stock') {
                button.removeClass('disabled').removeAttr('aria-disabled');
            }
        }
    });
    return false;
}

/* The {message} of an error response, whether or not jQuery parsed it; otherwise the fallback. */
function messageFrom(jqXHR, fallback) {
    if (jqXHR.responseJSON && jqXHR.responseJSON.message) {
        return jqXHR.responseJSON.message;
    }
    try {
        var parsed = JSON.parse(jqXHR.responseText);
        if (parsed && parsed.message) {
            return parsed.message;
        }
    } catch (e) {
        // not JSON
    }
    return fallback;
}

/* Shows a message to the shopper: in #user-message when the page has one, otherwise as an alert. */
function showUserMessage(message, kind) {
    var box = $('#user-message');
    if (!box.length) {
        window.alert(message);
        return;
    }
    var alert = $('<div class="alert alert-dismissible" role="alert">' +
        '<button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> </div>');
    alert.addClass(kind === 'success' ? 'alert-success' : 'alert-danger');
    alert.append(document.createTextNode(message));
    box.empty().append(alert);
}

/* ---- Stock ----
 * Socks carry their stock as `count`. Pages mark stock elements with data-stock and the matching
 * Add to cart link with class add-to-cart inside the same .stock-scope element. */
var LOW_STOCK = 5;

function stockLabel(count) {
    if (typeof count !== 'number' || isNaN(count)) {
        return null;
    }
    if (count <= 0) {
        return {text: 'Out of stock', css: 'text-danger', soldOut: true};
    }
    if (count <= LOW_STOCK) {
        return {text: 'Only ' + count + ' left', css: 'text-warning', soldOut: false};
    }
    return null;
}

/* Fills every [data-stock] under root, and disables the Add to cart and Buy now links next to sold-out socks. */
function showStock(root) {
    $(root || document).find('[data-stock]').addBack('[data-stock]').each(function () {
        var label = stockLabel(parseInt($(this).attr('data-stock'), 10));
        $(this).empty();
        if (!label) {
            return;
        }
        $(this).append($('<strong>').addClass(label.css).text(label.text));
        if (label.soldOut) {
            $(this).closest('.stock-scope').find('.add-to-cart, .buy-now')
                .addClass('disabled').attr('aria-disabled', 'true').attr('onclick', 'return false;')
                .attr('title', 'Out of stock');
        }
    });
}

/* Order status as shown to the shopper: Pending (checkout running), Confirmed (paid), Shipped, Delivered or
 * Cancelled. Anything else (orders saved before statuses existed) counts as shipped. */
var ORDER_STATUS_LABELS = {
    PENDING: {text: 'Pending', css: 'label-warning'},
    CONFIRMED: {text: 'Confirmed', css: 'label-info'},
    SHIPPED: {text: 'Shipped', css: 'label-primary'},
    DELIVERED: {text: 'Delivered', css: 'label-success'},
    CANCELLED: {text: 'Cancelled', css: 'label-default'}
};

function orderStatusLabel(status) {
    return ORDER_STATUS_LABELS[status] || ORDER_STATUS_LABELS.SHIPPED;
}

/* True for an order whose checkout failed (cancelled with a reason, never confirmed): nothing was charged. */
function checkoutFailed(order) {
    return order.status === 'CANCELLED' && !!order.cancelReason && !order.confirmedAt;
}

/* The progress of an order: Pending -> Confirmed -> Shipped -> Delivered, each with the date it was reached (or
 * null when that wasn't recorded, e.g. older orders) and whether it has been reached. Null for cancelled orders,
 * which show their cancelled note instead. */
function orderSteps(order) {
    if (order.status === 'CANCELLED') {
        return null;
    }
    var sequence = ['PENDING', 'CONFIRMED', 'SHIPPED', 'DELIVERED'];
    var current = -1;
    for (var s = 0; s < sequence.length; s++) {
        if (sequence[s] === order.status) {
            current = s;
        }
    }
    if (current < 0) {
        current = 2; // no status: shipped before statuses existed
    }
    var dates = [order.date, order.confirmedAt, order.shippedAt, order.deliveredAt];
    var steps = [];
    for (var i = 0; i < sequence.length; i++) {
        steps.push({
            status: sequence[i],
            text: ORDER_STATUS_LABELS[sequence[i]].text,
            reached: i <= current,
            current: i === current,
            date: i <= current && dates[i] ? dates[i] : null
        });
    }
    return steps;
}

/* Status label for an order in the history, with the refund state of a cancelled order, or the reason a checkout
 * failed. The text is plain: escape it before putting it into HTML. */
function orderListLabel(order) {
    var label = orderStatusLabel(order.status);
    if (checkoutFailed(order)) {
        return {text: 'Cancelled \u00b7 ' + order.cancelReason, css: label.css};
    }
    if (order.status === 'CANCELLED') {
        if (order.refundStatus === 'REFUNDED') {
            return {text: 'Cancelled \u00b7 Refunded', css: label.css};
        }
        if (order.refundStatus === 'PENDING') {
            return {text: 'Cancelled \u00b7 Refund pending', css: 'label-warning'};
        }
    }
    return label;
}

/* What a shopper would get back on cancelling: the items, not the shipping (Premium shipping is free). */
/* The currency an order was placed (and is refunded) in; orders from before currencies are USD. */
function orderCurrency(order) {
    return (order && order.currency) || 'USD';
}

function itemsRefundAmount(order) {
    var cents = Math.round((order.total || 0) * 100) - Math.round((order.shipping || 0) * 100);
    return Math.max(0, cents) / 100;
}

/* ---- Returns and replacements of delivered orders ---- */

var RETURN_STATUS_LABELS = {
    REQUESTED: {text: 'Requested', css: 'label-warning'},
    RECEIVED: {text: 'Received', css: 'label-info'},
    REFUNDED: {text: 'Refunded', css: 'label-success'},
    REPLACEMENT_SHIPPED: {text: 'Replacement shipped', css: 'label-success'},
    CANCELLED: {text: 'Cancelled', css: 'label-default'},
    EXPIRED: {text: 'Expired', css: 'label-default'}
};

/* Shown on a shipped order: returns open once it is delivered. */
var RETURN_WINDOW_DAYS = 30;
function shippedReturnNote() {
    return 'Once this order is delivered you can return or replace items for ' + RETURN_WINDOW_DAYS + ' days.';
}

function returnStatusLabel(status) {
    return RETURN_STATUS_LABELS[status] || {text: String(status || ''), css: 'label-default'};
}

/* "Refund for 2 socks" / "Replacement for 1 sock" (plain text). */
function returnTitle(ret) {
    var count = 0;
    (ret.lines || []).forEach(function (line) { count += line.quantity || 0; });
    return (ret.type === 'REPLACEMENT' ? 'Replacement' : 'Refund') + ' for ' + count + (count === 1 ? ' sock' : ' socks');
}

/* Where a return stands, in words (plain text; show it with .text()). */
function returnNote(ret) {
    var replacement = ret.type === 'REPLACEMENT';
    if (ret.status === 'CANCELLED' || ret.status === 'EXPIRED') {
        var why = ret.status === 'CANCELLED' ? 'You cancelled this return.'
            : 'This return expired: nothing arrived within 14 days of asking.';
        return why + (replacement ? ' The socks set aside for your replacement went back into stock.' : '') +
            ' You can ask again while the return window is open.';
    }
    if (ret.status === 'REQUESTED') {
        return replacement
            ? 'Please send the socks back to us. Your replacement is set aside and is sent once they arrive.'
            : 'Please send the socks back to us. Your refund is paid once they arrive.';
    }
    if (ret.status === 'REPLACEMENT_SHIPPED') {
        var when = ret.completedAt ? ' on ' + String(ret.completedAt).split('.')[0].replace('T', ' ') : '';
        return 'We received your socks and sent your replacement' + when + '.';
    }
    if (replacement) {
        return 'We received your socks; your replacement is on its way to shipping.';
    }
    var points = ret.pointsGivenBack > 0
        ? ' The ' + ret.pointsGivenBack + ' loyalty points you spent on them were returned to you.' : '';
    if (ret.refundStatus === 'NOT_REQUIRED') {
        return 'We received your socks.' + (points || ' Nothing was paid for them, so there is nothing to refund.');
    }
    return 'We received your socks. ' + refundLabel(ret) + points;
}

/* The body to request a return: the lines with a quantity above 0, as whole numbers. Null when there are none. */
function returnRequestBody(type, reason, quantities) {
    var lines = [];
    Object.keys(quantities || {}).forEach(function (itemId) {
        var quantity = Number(quantities[itemId]);
        if (quantity > 0 && quantity % 1 === 0) {
            lines.push({itemId: itemId, quantity: quantity});
        }
    });
    if (!lines.length) {
        return null;
    }
    var body = {type: type, lines: lines};
    if (reason && String(reason).trim()) {
        body.reason = String(reason).trim();
    }
    return body;
}

/* A loyalty movement as shown in the points history: the order it belongs to and what happened. Points taken
 * back for returned socks are recorded under the return ("<order id>-R<n>"); they link to the order. */
var LOYALTY_LABELS = {
    EARN: 'Earned on an order',
    REDEEM: 'Spent on an order',
    CLAWBACK: 'Taken back: order cancelled',
    RETURN: 'Returned: order cancelled or not placed'
};

function loyaltyMovement(movement) {
    var match = /^([0-9a-f]{24})-R\d+$/.exec(movement.orderId || '');
    if (match) {
        var label = movement.type === 'CLAWBACK' ? 'Taken back: socks returned'
            : movement.type === 'RETURN' ? 'Given back: socks returned'
            : (LOYALTY_LABELS[movement.type] || movement.type);
        return {orderId: match[1], label: label};
    }
    return {orderId: movement.orderId, label: LOYALTY_LABELS[movement.type] || movement.type};
}

/* The refund sentence for a cancelled order (plain text; show it with .text()). */
function refundLabel(order) {
    var amount = typeof order.refundAmount === 'number' ? formatMoney(order.refundAmount, orderCurrency(order)) : '';
    if (order.refundStatus === 'REFUNDED') {
        var when = order.refundedAt ? ' on ' + String(order.refundedAt).split('.')[0].replace('T', ' ') : '';
        return 'A refund of ' + amount + ' for your items was issued' + when + '. Shipping is not refunded.';
    }
    if (order.refundStatus === 'PENDING') {
        return 'A refund of ' + amount + ' for your items is being processed. Shipping is not refunded.';
    }
    if (order.refundStatus === 'NOT_REQUIRED') {
        return 'Nothing was paid for the items, so there is nothing to refund.';
    }
    return 'The payment was not refunded automatically; please contact us for a refund.';
}

function deleteCart() {
    $.ajax({
        url: "cart",
        type: "DELETE",
        async: true,
        success: function (data, textStatus, jqXHR) {
            console.log("Cart deleted.");
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        }
    });
}

function addToCart(id) {
    console.log("Sending request to add to cart: " + id);
    $.ajax({
        url: "cart",
        type: "POST",
        data: JSON.stringify({"id": id}),
        success: function (data, textStatus, jqXHR) {
            console.log('Item added: ' + id + ', ' + textStatus);
            location.reload();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.error('Could not add item: ' + id + ', due to: ' + textStatus + ' | ' + errorThrown);
            // e.g. 409 "Holy is out of stock." / "Only 1 of Holy left."
            showUserMessage(messageFrom(jqXHR, "Could not add this sock to your basket."));
        }
    });
    return false;
}

/* ---- Wishlist ----
 * Logged-in customers only; guests are shown the login box. The server takes the customer from the session. */
function addToWishlist(id) {
    if (!$.cookie('logged_in')) {
        showUserMessage("Log in to save socks to your wishlist.");
        $('#login-modal').modal('show');
        return false;
    }
    $.ajax({
        url: "wishlist",
        type: "POST",
        contentType: "application/json; charset=utf-8",
        data: JSON.stringify({"id": id}),
        success: function (data, textStatus, jqXHR) {
            showUserMessage(jqXHR.status === 200 ? "This sock is already on your wishlist."
                                                 : "Saved to your wishlist.", 'success');
        },
        error: function (jqXHR) {
            if (jqXHR.status === 401) {
                $('#login-modal').modal('show');
            }
            showUserMessage(messageFrom(jqXHR, "Could not save this sock to your wishlist."));
        }
    });
    return false;
}

function loadWishlist(callback) {
    $.ajax({
        url: "wishlist",
        type: "GET",
        dataType: "json",
        success: function (items) { callback(null, items); },
        error: function (jqXHR) { callback(jqXHR); }
    });
}

function removeFromWishlist(id, next) {
    $.ajax({
        url: "wishlist/" + encodeURIComponent(id),
        type: "DELETE",
        success: function () { next(); },
        error: function (jqXHR) { next(messageFrom(jqXHR, "Could not remove this sock from your wishlist.")); }
    });
    return false;
}

/* Moves one sock into the basket; it comes off the wishlist. A stock refusal leaves it where it is. */
function moveWishlistItemToCart(id, next) {
    $.ajax({
        url: "wishlist/" + encodeURIComponent(id) + "/move",
        type: "POST",
        contentType: "application/json; charset=utf-8",
        data: JSON.stringify({}),
        dataType: "json",
        success: function (data) { next(null, data); },
        error: function (jqXHR) { next(messageFrom(jqXHR, "Could not move this sock to your basket.")); }
    });
    return false;
}

// function update To Cart(itemId, quantity, callback)
// cart/update request sent to frontend server (index.js - app.post("/cart/update" function...)
function updateToCart(id, quantity, next) {

	console.log("Sending request to update cart: item: " + id + " quantity: " + quantity);
    $.ajax({
        url: "cart/update",
        type: "POST",
        data: JSON.stringify({"id": id, "quantity": quantity}),
        success: function (data, textStatus, jqXHR) {
            console.log('Item updated: ' + id + ', ' + textStatus);
            next();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.error('Could not update item: ' + id + ', due to: ' + textStatus + ' | ' + errorThrown);
            // Pass the reason on (e.g. "Quantity must be a whole number of at least 1.") so the page can show it.
            next((jqXHR.responseJSON && jqXHR.responseJSON.message) || "Could not update an item in your basket.");
        }
    });
}

function username(id, callback) {
    console.log("Requesting user account information " + id);
    $.ajax({
        url: "customers/" + id,
        type: "GET",
        success: function (data, textStatus, jqXHR) {
            json = JSON.parse(data);
            if (json.status_code !== 500) {
                callback(json.firstName + " " + json.lastName);
            } else {
                console.error('Could not get user information: ' + id + ', due to: ' + json.status_text + ' | ' + json.error);
                return callback(undefined);
            }
        },
        error: function (jqXHR, textStatus, errorThrown) {
            console.error('Could not get user information: ' + id + ', due to: ' + textStatus + ' | ' + errorThrown);
        }
    });
}

function address() {
    var data = {
        "number": $("#form-number").val(),
        "street": $("#form-street").val(),
        "city": $("#form-city").val(),
        "postcode": $("#form-post-code").val(),
        "country": $("#form-country").val()
    };
    $.ajax({
        url: "addresses",
        type: "POST",
        async: false,
        data: JSON.stringify(data),
        success: function (data, textStatus, jqXHR) {
            location.reload();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Error saving the address. ' + errorThrown + '</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
    });
    return false;
}

function card() {
    var data = {
        "longNum": $("#form-card-number").val(),
        "expires": $("#form-expires").val(),
        "ccv": $("#form-ccv").val()
    };
    $.ajax({
        url: "cards",
        type: "POST",
        async: false,
        data: JSON.stringify(data),
        success: function (data, textStatus, jqXHR) {
            location.reload();
        },
        error: function (jqXHR, textStatus, errorThrown) {
            $("#user-message").html('<div class="alert alert-danger alert-dismissible" role="alert"><button type="button" class="close" data-dismiss="alert" aria-label="Close"><span aria-hidden="true">&times;</span></button> Error saving the creditcard. ' + errorThrown + '</div>');
            console.log('error: ' + JSON.stringify(jqXHR));
            console.log('error: ' + textStatus);
            console.log('error: ' + errorThrown);
        },
    });
    return false;
}
