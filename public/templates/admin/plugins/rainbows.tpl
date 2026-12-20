<div class="acp-page-container">
	<!-- IMPORT admin/partials/settings/header.tpl -->

	<div class="row m-0">
		<div id="spy-container" class="col-12 col-md-8 px-0 mb-4" tabindex="0">
			<form role="form" id="rainbows">
				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">Usage</h5>

					<div class="alert alert-info">
						<h4>Manual Usage</h4>
						<p>Surround text with <code>~[ ]~</code> or <code>-= =-</code> to make rainbows, or use the rainbow button in the composer.</p>
						<p><code>~[Rainbow Text]~</code> &nbsp; <code>-=Rainbow Text=-</code></p>
						<p>Add options in parenthesis like so:</p>
						<p><code>~[Rainbow Text]~(red,yellow,blue,range:3)</code> &nbsp; <code>-=(red,yellow,blue,range:3)Rainbow Text=-</code></p>
						<p>Options include:</p>
						<ul>
							<li>Any CSS valid color
								<ul>
									<li>Adds that color to the spectrum used in the rainbow.</li>
								</ul>
							</li>
							<li>range:&#123;number&#125;
								<ul>
									<li>Repeats the spectrum after &#123;number&#125; characters, instead of stretching it over the whole text.</li>
								</ul>
							</li>
							<li>bg:&#123;color&#125;
								<ul>
									<li>Puts a background color &#123;color&#125; behind the text.</li>
								</ul>
							</li>
							<li>mirror
								<ul>
									<li>Runs the colors there and back again, so red,blue,mirror goes red, blue, red.</li>
								</ul>
							</li>
							<li>theme:&#123;name&#125;
								<ul>
									<li>Uses the theme &#123;name&#125; to make the rainbow. Themes are created below.</li>
								</ul>
							</li>
						</ul>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">Posts</h5>

					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" data-key="postsEnabled" id="postsEnabled">
						<label class="form-check-label" for="postsEnabled">Enable colors in posts.</label>
					</div>
					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" data-key="postsModsOnly" id="postsModsOnly">
						<label class="form-check-label" for="postsModsOnly">Only allow moderators to use colors in posts.</label>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">Preset Themes</h5>

					<p class="form-text">Use a theme with the option <code>theme:&#123;name&#125;</code>. Its options are a comma separated list, like the ones above.</p>
					<div id="rainbows-themes" class="mb-2"></div>
					<button type="button" class="btn btn-light border btn-sm" id="rainbows-add-theme"><i class="fa fa-plus"></i> Add Theme</button>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">Topic Titles</h5>

					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" data-key="topicsEnabled" id="topicsEnabled">
						<label class="form-check-label" for="topicsEnabled">Enable colored topic titles.</label>
					</div>
					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" data-key="topicsModsOnly" id="topicsModsOnly">
						<label class="form-check-label" for="topicsModsOnly">Only allow moderators to use colors in topic titles.</label>
					</div>
				</div>

				<div class="mb-4">
					<h5 class="fw-bold tracking-tight settings-header">Tags</h5>

					<div class="form-check mb-2">
						<input type="checkbox" class="form-check-input" data-key="tagsEnabled" id="tagsEnabled">
						<label class="form-check-label" for="tagsEnabled">Enable colored tags.</label>
					</div>
					<div class="mb-3">
						<label class="form-label" for="hueModifier">Color Hue Modifier <small>Number 0-360</small></label>
						<input type="number" class="form-control" data-key="hueModifier" id="hueModifier" placeholder="0" min="0" max="360">
					</div>
					<div class="mb-3">
						<label class="form-label" for="lumModifier">Color Brightness Modifier <small>Number 0-80, lower is brighter.</small></label>
						<input type="number" class="form-control" data-key="lumModifier" id="lumModifier" placeholder="40" min="0" max="80">
					</div>
				</div>
			</form>
		</div>
	</div>
</div>
