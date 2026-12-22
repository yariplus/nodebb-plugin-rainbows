<div class="acp-page-container">
	<!-- IMPORT admin/partials/settings/header.tpl -->

	<div class="row m-0">
		<div id="spy-container" class="col-12 col-md-8 px-0 mb-4" tabindex="0">
			<form role="form" id="rainbows" autocomplete="off">
				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">[[rainbows:admin.usage]]</h5>

					<div class="alert alert-info">
						<p>[[rainbows:admin.usage-markers]]</p>
						<p><code>~[Rainbow Text]~</code> &nbsp; <code>-=Rainbow Text=-</code></p>
						<p>[[rainbows:admin.usage-options]]</p>
						<p><code>~[Rainbow Text]~(red,yellow,blue,range:3)</code> &nbsp; <code>-=(red,yellow,blue,range:3)Rainbow Text=-</code></p>
						<ul class="mb-0">
							<li>[[rainbows:admin.option-color]]</li>
							<li><code>range:&#123;number&#125;</code> [[rainbows:admin.option-range]]</li>
							<li><code>bg:&#123;color&#125;</code> [[rainbows:admin.option-bg]]</li>
							<li><code>mirror</code> [[rainbows:admin.option-mirror]]</li>
							<li><code>theme:&#123;name&#125;</code> [[rainbows:admin.option-theme]]</li>
						</ul>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">[[rainbows:admin.posts]]</h5>

					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" name="postsEnabled" id="postsEnabled">
						<label class="form-check-label" for="postsEnabled">[[rainbows:admin.posts-enabled]]</label>
					</div>
					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" name="postsModsOnly" id="postsModsOnly">
						<label class="form-check-label" for="postsModsOnly">[[rainbows:admin.posts-mods-only]]</label>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">[[rainbows:admin.themes]]</h5>

					<p class="form-text">[[rainbows:admin.themes-help]]</p>
					<input type="hidden" name="themes">
					<div id="rainbows-themes" class="mb-2"></div>
					<button type="button" class="btn btn-light border btn-sm" id="rainbows-add-theme"><i class="fa fa-plus"></i> [[rainbows:admin.add-theme]]</button>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">[[rainbows:admin.topics]]</h5>

					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" name="topicsEnabled" id="topicsEnabled">
						<label class="form-check-label" for="topicsEnabled">[[rainbows:admin.topics-enabled]]</label>
					</div>
					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" name="topicsModsOnly" id="topicsModsOnly">
						<label class="form-check-label" for="topicsModsOnly">[[rainbows:admin.topics-mods-only]]</label>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">[[rainbows:admin.tags]]</h5>

					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" name="tagsEnabled" id="tagsEnabled">
						<label class="form-check-label" for="tagsEnabled">[[rainbows:admin.tags-enabled]]</label>
					</div>
					<div class="mb-3">
						<label class="form-label" for="hueModifier">[[rainbows:admin.hue]] <small class="text-muted">[[rainbows:admin.hue-help]]</small></label>
						<input type="number" class="form-control" name="hueModifier" id="hueModifier" placeholder="0" min="0" max="360" required>
					</div>
					<div class="mb-3">
						<label class="form-label" for="lumModifier">[[rainbows:admin.brightness]] <small class="text-muted">[[rainbows:admin.brightness-help]]</small></label>
						<input type="number" class="form-control" name="lumModifier" id="lumModifier" placeholder="40" min="0" max="80" required>
					</div>
				</div>
			</form>
		</div>
	</div>
</div>
